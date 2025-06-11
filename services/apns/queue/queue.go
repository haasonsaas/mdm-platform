package queue

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"mdm-apns/apns"
)

// Queue represents a push notification queue
type Queue struct {
	items       []*QueueItem
	mu          sync.RWMutex
	maxSize     int
	persistence PersistenceLayer
	logger      Logger
	metrics     Metrics

	// Processing state
	processing  bool
	processorMu sync.Mutex
	stopChan    chan struct{}
	
	// Rate limiting
	rateLimiter *RateLimiter
}

// QueueItem represents an item in the notification queue
type QueueItem struct {
	ID           string                `json:"id"`
	Notification *apns.Notification    `json:"notification"`
	Priority     Priority              `json:"priority"`
	CreatedAt    time.Time             `json:"created_at"`
	ScheduledFor *time.Time            `json:"scheduled_for,omitempty"`
	Attempts     int                   `json:"attempts"`
	MaxAttempts  int                   `json:"max_attempts"`
	LastAttempt  *time.Time            `json:"last_attempt,omitempty"`
	Status       QueueItemStatus       `json:"status"`
	Error        string                `json:"error,omitempty"`
	Metadata     map[string]interface{} `json:"metadata,omitempty"`
}

// Priority levels for queue items
type Priority int

const (
	PriorityLow Priority = iota
	PriorityNormal
	PriorityHigh
	PriorityCritical
)

// QueueItemStatus represents the status of a queue item
type QueueItemStatus string

const (
	StatusPending    QueueItemStatus = "pending"
	StatusProcessing QueueItemStatus = "processing"
	StatusCompleted  QueueItemStatus = "completed"
	StatusFailed     QueueItemStatus = "failed"
	StatusScheduled  QueueItemStatus = "scheduled"
)

// Logger interface for queue logging
type Logger interface {
	Info(msg string, fields ...interface{})
	Error(msg string, fields ...interface{})
	Debug(msg string, fields ...interface{})
	Warn(msg string, fields ...interface{})
}

// Metrics interface for queue monitoring
type Metrics interface {
	IncrementCounter(name string, tags map[string]string)
	RecordGauge(name string, value float64, tags map[string]string)
	RecordTiming(name string, duration time.Duration, tags map[string]string)
}

// PersistenceLayer interface for queue persistence
type PersistenceLayer interface {
	SaveQueue(items []*QueueItem) error
	LoadQueue() ([]*QueueItem, error)
	SaveItem(item *QueueItem) error
	DeleteItem(id string) error
}

// Config holds configuration for the queue
type Config struct {
	MaxSize         int
	Persistence     PersistenceLayer
	Logger          Logger
	Metrics         Metrics
	RateLimiter     *RateLimiter
}

// NewQueue creates a new notification queue
func NewQueue(config Config) (*Queue, error) {
	if config.MaxSize == 0 {
		config.MaxSize = 10000 // Default max size
	}

	queue := &Queue{
		items:       make([]*QueueItem, 0),
		maxSize:     config.MaxSize,
		persistence: config.Persistence,
		logger:      config.Logger,
		metrics:     config.Metrics,
		rateLimiter: config.RateLimiter,
		stopChan:    make(chan struct{}),
	}

	// Load persisted items if available
	if config.Persistence != nil {
		if items, err := config.Persistence.LoadQueue(); err == nil {
			queue.items = items
			if config.Logger != nil {
				config.Logger.Info("Loaded persisted queue items", "count", len(items))
			}
		} else if config.Logger != nil {
			config.Logger.Warn("Failed to load persisted queue", "error", err)
		}
	}

	return queue, nil
}

// Enqueue adds a notification to the queue
func (q *Queue) Enqueue(notification *apns.Notification, priority Priority, options ...EnqueueOption) (*QueueItem, error) {
	q.mu.Lock()
	defer q.mu.Unlock()

	// Check queue size limit
	if len(q.items) >= q.maxSize {
		return nil, fmt.Errorf("queue is full (max size: %d)", q.maxSize)
	}

	// Create queue item
	item := &QueueItem{
		ID:           generateID(),
		Notification: notification,
		Priority:     priority,
		CreatedAt:    time.Now(),
		MaxAttempts:  3, // Default
		Status:       StatusPending,
		Metadata:     make(map[string]interface{}),
	}

	// Apply options
	for _, option := range options {
		option(item)
	}

	// Insert item in priority order
	insertIndex := q.findInsertionIndex(item)
	q.items = append(q.items[:insertIndex], append([]*QueueItem{item}, q.items[insertIndex:]...)...)

	// Persist if configured
	if q.persistence != nil {
		if err := q.persistence.SaveItem(item); err != nil && q.logger != nil {
			q.logger.Error("Failed to persist queue item", "error", err, "item_id", item.ID)
		}
	}

	// Record metrics
	if q.metrics != nil {
		q.metrics.IncrementCounter("queue.enqueued", map[string]string{
			"priority": priorityString(priority),
		})
		q.metrics.RecordGauge("queue.size", float64(len(q.items)), nil)
	}

	if q.logger != nil {
		q.logger.Debug("Item enqueued",
			"item_id", item.ID,
			"priority", priorityString(priority),
			"device_token", notification.DeviceToken[:8]+"...",
		)
	}

	return item, nil
}

// EnqueueOption configures queue item creation
type EnqueueOption func(*QueueItem)

// WithScheduledTime schedules the notification for a specific time
func WithScheduledTime(scheduledTime time.Time) EnqueueOption {
	return func(item *QueueItem) {
		item.ScheduledFor = &scheduledTime
		item.Status = StatusScheduled
	}
}

// WithMaxAttempts sets the maximum retry attempts
func WithMaxAttempts(maxAttempts int) EnqueueOption {
	return func(item *QueueItem) {
		item.MaxAttempts = maxAttempts
	}
}

// WithMetadata adds metadata to the queue item
func WithMetadata(metadata map[string]interface{}) EnqueueOption {
	return func(item *QueueItem) {
		for k, v := range metadata {
			item.Metadata[k] = v
		}
	}
}

// Dequeue removes and returns the next item from the queue
func (q *Queue) Dequeue() *QueueItem {
	q.mu.Lock()
	defer q.mu.Unlock()

	// Find the next processable item
	for i, item := range q.items {
		if q.isProcessable(item) {
			// Remove from queue
			q.items = append(q.items[:i], q.items[i+1:]...)
			
			// Update status
			item.Status = StatusProcessing
			
			// Record metrics
			if q.metrics != nil {
				q.metrics.IncrementCounter("queue.dequeued", map[string]string{
					"priority": priorityString(item.Priority),
				})
				q.metrics.RecordGauge("queue.size", float64(len(q.items)), nil)
			}
			
			return item
		}
	}

	return nil
}

// CompleteItem marks an item as completed
func (q *Queue) CompleteItem(itemID string) error {
	q.mu.Lock()
	defer q.mu.Unlock()

	return q.updateItemStatus(itemID, StatusCompleted, "")
}

// FailItem marks an item as failed and potentially requeues it
func (q *Queue) FailItem(itemID string, err error) error {
	q.mu.Lock()
	defer q.mu.Unlock()

	// Find the item (might be outside the queue if it was dequeued)
	item := q.findItemByID(itemID)
	if item == nil {
		return fmt.Errorf("item not found: %s", itemID)
	}

	item.Attempts++
	item.LastAttempt = timePtr(time.Now())
	item.Error = err.Error()

	if item.Attempts >= item.MaxAttempts {
		// Max attempts reached, mark as failed
		item.Status = StatusFailed
		
		if q.metrics != nil {
			q.metrics.IncrementCounter("queue.failed", map[string]string{
				"priority": priorityString(item.Priority),
				"reason":   "max_attempts",
			})
		}
		
		if q.logger != nil {
			q.logger.Error("Item failed after max attempts",
				"item_id", itemID,
				"attempts", item.Attempts,
				"error", err.Error(),
			)
		}
	} else {
		// Requeue for retry with exponential backoff
		backoffDuration := time.Duration(item.Attempts*item.Attempts) * time.Second
		scheduledTime := time.Now().Add(backoffDuration)
		item.ScheduledFor = &scheduledTime
		item.Status = StatusScheduled
		
		// Add back to queue
		insertIndex := q.findInsertionIndex(item)
		q.items = append(q.items[:insertIndex], append([]*QueueItem{item}, q.items[insertIndex:]...)...)
		
		if q.metrics != nil {
			q.metrics.IncrementCounter("queue.retried", map[string]string{
				"priority": priorityString(item.Priority),
				"attempt":  fmt.Sprintf("%d", item.Attempts),
			})
		}
		
		if q.logger != nil {
			q.logger.Info("Item scheduled for retry",
				"item_id", itemID,
				"attempt", item.Attempts,
				"scheduled_for", scheduledTime,
				"error", err.Error(),
			)
		}
	}

	// Persist changes
	if q.persistence != nil {
		if err := q.persistence.SaveItem(item); err != nil && q.logger != nil {
			q.logger.Error("Failed to persist item update", "error", err, "item_id", itemID)
		}
	}

	return nil
}

// Size returns the current queue size
func (q *Queue) Size() int {
	q.mu.RLock()
	defer q.mu.RUnlock()
	return len(q.items)
}

// Stats returns queue statistics
func (q *Queue) Stats() QueueStats {
	q.mu.RLock()
	defer q.mu.RUnlock()

	stats := QueueStats{
		TotalItems: len(q.items),
		ByStatus:   make(map[QueueItemStatus]int),
		ByPriority: make(map[Priority]int),
	}

	for _, item := range q.items {
		stats.ByStatus[item.Status]++
		stats.ByPriority[item.Priority]++
	}

	return stats
}

// QueueStats holds queue statistics
type QueueStats struct {
	TotalItems int                        `json:"total_items"`
	ByStatus   map[QueueItemStatus]int    `json:"by_status"`
	ByPriority map[Priority]int           `json:"by_priority"`
}

// Helper methods

func (q *Queue) isProcessable(item *QueueItem) bool {
	switch item.Status {
	case StatusPending:
		return true
	case StatusScheduled:
		return item.ScheduledFor != nil && time.Now().After(*item.ScheduledFor)
	default:
		return false
	}
}

func (q *Queue) findInsertionIndex(item *QueueItem) int {
	for i, existing := range q.items {
		if item.Priority > existing.Priority {
			return i
		}
		if item.Priority == existing.Priority && item.CreatedAt.Before(existing.CreatedAt) {
			return i
		}
	}
	return len(q.items)
}

func (q *Queue) findItemByID(id string) *QueueItem {
	for _, item := range q.items {
		if item.ID == id {
			return item
		}
	}
	return nil
}

func (q *Queue) updateItemStatus(itemID string, status QueueItemStatus, errorMsg string) error {
	item := q.findItemByID(itemID)
	if item == nil {
		return fmt.Errorf("item not found: %s", itemID)
	}

	item.Status = status
	if errorMsg != "" {
		item.Error = errorMsg
	}

	// Persist changes
	if q.persistence != nil {
		if err := q.persistence.SaveItem(item); err != nil {
			return fmt.Errorf("failed to persist item update: %w", err)
		}
	}

	return nil
}

func generateID() string {
	return fmt.Sprintf("%d-%d", time.Now().UnixNano(), time.Now().Nanosecond())
}

func priorityString(p Priority) string {
	switch p {
	case PriorityLow:
		return "low"
	case PriorityNormal:
		return "normal"
	case PriorityHigh:
		return "high"
	case PriorityCritical:
		return "critical"
	default:
		return "unknown"
	}
}

func timePtr(t time.Time) *time.Time {
	return &t
}