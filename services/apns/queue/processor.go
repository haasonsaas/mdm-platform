package queue

import (
	"context"
	"sync"
	"time"

	"mdm-apns/apns"
)

// Processor handles the delivery of notifications from the queue
type Processor struct {
	queue       *Queue
	client      *apns.Client
	concurrency int
	logger      Logger
	metrics     Metrics
	
	// Processing state
	running   bool
	mu        sync.RWMutex
	stopChan  chan struct{}
	workers   []*worker
}

// ProcessorConfig holds configuration for the processor
type ProcessorConfig struct {
	Queue       *Queue
	Client      *apns.Client
	Concurrency int
	Logger      Logger
	Metrics     Metrics
}

// NewProcessor creates a new notification processor
func NewProcessor(config ProcessorConfig) *Processor {
	if config.Concurrency == 0 {
		config.Concurrency = 5 // Default concurrency
	}

	return &Processor{
		queue:       config.Queue,
		client:      config.Client,
		concurrency: config.Concurrency,
		logger:      config.Logger,
		metrics:     config.Metrics,
		stopChan:    make(chan struct{}),
	}
}

// Start begins processing notifications from the queue
func (p *Processor) Start(ctx context.Context) error {
	p.mu.Lock()
	defer p.mu.Unlock()

	if p.running {
		return nil
	}

	p.running = true
	p.workers = make([]*worker, p.concurrency)

	// Start worker goroutines
	for i := 0; i < p.concurrency; i++ {
		w := &worker{
			id:        i,
			processor: p,
			queue:     p.queue,
			client:    p.client,
			logger:    p.logger,
			metrics:   p.metrics,
		}
		p.workers[i] = w
		go w.run(ctx)
	}

	if p.logger != nil {
		p.logger.Info("Notification processor started", "concurrency", p.concurrency)
	}

	return nil
}

// Stop stops the notification processor
func (p *Processor) Stop() error {
	p.mu.Lock()
	defer p.mu.Unlock()

	if !p.running {
		return nil
	}

	close(p.stopChan)
	p.running = false

	if p.logger != nil {
		p.logger.Info("Notification processor stopped")
	}

	return nil
}

// IsRunning returns true if the processor is running
func (p *Processor) IsRunning() bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.running
}

// GetStats returns processor statistics
func (p *Processor) GetStats() ProcessorStats {
	p.mu.RLock()
	defer p.mu.RUnlock()

	stats := ProcessorStats{
		Running:     p.running,
		Concurrency: p.concurrency,
		Workers:     make([]WorkerStats, len(p.workers)),
	}

	for i, w := range p.workers {
		if w != nil {
			stats.Workers[i] = w.getStats()
		}
	}

	return stats
}

// ProcessorStats holds processor statistics
type ProcessorStats struct {
	Running     bool          `json:"running"`
	Concurrency int           `json:"concurrency"`
	Workers     []WorkerStats `json:"workers"`
}

// WorkerStats holds worker statistics
type WorkerStats struct {
	ID        int   `json:"id"`
	Active    bool  `json:"active"`
	Processed int64 `json:"processed"`
	Errors    int64 `json:"errors"`
}

// worker represents a worker goroutine that processes notifications
type worker struct {
	id        int
	processor *Processor
	queue     *Queue
	client    *apns.Client
	logger    Logger
	metrics   Metrics
	
	// Statistics
	processed int64
	errors    int64
	active    bool
	mu        sync.RWMutex
}

// run starts the worker loop
func (w *worker) run(ctx context.Context) {
	defer func() {
		w.mu.Lock()
		w.active = false
		w.mu.Unlock()
	}()

	w.mu.Lock()
	w.active = true
	w.mu.Unlock()

	if w.logger != nil {
		w.logger.Debug("Worker started", "worker_id", w.id)
	}

	ticker := time.NewTicker(100 * time.Millisecond) // Check for work every 100ms
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-w.processor.stopChan:
			return
		case <-ticker.C:
			w.processNext(ctx)
		}
	}
}

// processNext processes the next item from the queue
func (w *worker) processNext(ctx context.Context) {
	// Apply rate limiting if configured
	if w.queue.rateLimiter != nil {
		if !w.queue.rateLimiter.Allow() {
			return // Rate limit hit, skip this cycle
		}
	}

	// Get next item from queue
	item := w.queue.Dequeue()
	if item == nil {
		return // No work available
	}

	startTime := time.Now()
	
	if w.logger != nil {
		w.logger.Debug("Processing notification",
			"worker_id", w.id,
			"item_id", item.ID,
			"device_token", item.Notification.DeviceToken[:8]+"...",
		)
	}

	// Send notification
	response, err := w.client.Send(ctx, item.Notification)
	
	// Record processing time
	processingTime := time.Since(startTime)
	if w.metrics != nil {
		w.metrics.RecordTiming("processor.item_processing_time", processingTime, map[string]string{
			"worker_id": string(rune(w.id)),
		})
	}

	if err != nil {
		// Handle send error
		w.handleError(item, err)
		return
	}

	if response.IsSuccess() {
		// Successful delivery
		w.handleSuccess(item, response)
	} else {
		// APNs returned an error
		w.handleAPNsError(item, response)
	}
}

// handleSuccess handles successful notification delivery
func (w *worker) handleSuccess(item *QueueItem, response *apns.Response) {
	w.mu.Lock()
	w.processed++
	w.mu.Unlock()

	// Mark item as completed
	if err := w.queue.CompleteItem(item.ID); err != nil && w.logger != nil {
		w.logger.Error("Failed to mark item as completed", "error", err, "item_id", item.ID)
	}

	if w.metrics != nil {
		w.metrics.IncrementCounter("processor.notifications_sent", map[string]string{
			"priority": priorityString(item.Priority),
			"status":   "success",
		})
	}

	if w.logger != nil {
		w.logger.Info("Notification delivered successfully",
			"worker_id", w.id,
			"item_id", item.ID,
			"apns_id", response.ApnsID,
			"device_token", item.Notification.DeviceToken[:8]+"...",
		)
	}
}

// handleError handles general send errors
func (w *worker) handleError(item *QueueItem, err error) {
	w.mu.Lock()
	w.errors++
	w.mu.Unlock()

	// Fail the item (will handle retry logic)
	if failErr := w.queue.FailItem(item.ID, err); failErr != nil && w.logger != nil {
		w.logger.Error("Failed to handle item error", "error", failErr, "item_id", item.ID)
	}

	if w.metrics != nil {
		w.metrics.IncrementCounter("processor.notifications_sent", map[string]string{
			"priority": priorityString(item.Priority),
			"status":   "error",
		})
	}

	if w.logger != nil {
		w.logger.Error("Failed to send notification",
			"worker_id", w.id,
			"item_id", item.ID,
			"error", err.Error(),
			"device_token", item.Notification.DeviceToken[:8]+"...",
		)
	}
}

// handleAPNsError handles APNs-specific errors
func (w *worker) handleAPNsError(item *QueueItem, response *apns.Response) {
	w.mu.Lock()
	w.errors++
	w.mu.Unlock()

	// Check if error is retryable
	if response.IsRetryable() {
		// Retry with exponential backoff
		if failErr := w.queue.FailItem(item.ID, fmt.Errorf("APNs error: %s", response.Reason)); failErr != nil && w.logger != nil {
			w.logger.Error("Failed to handle retryable APNs error", "error", failErr, "item_id", item.ID)
		}
	} else {
		// Non-retryable error, mark as permanently failed
		if err := w.queue.CompleteItem(item.ID); err != nil && w.logger != nil {
			w.logger.Error("Failed to mark non-retryable item as completed", "error", err, "item_id", item.ID)
		}
	}

	if w.metrics != nil {
		w.metrics.IncrementCounter("processor.notifications_sent", map[string]string{
			"priority":   priorityString(item.Priority),
			"status":     "apns_error",
			"retryable":  fmt.Sprintf("%t", response.IsRetryable()),
			"status_code": fmt.Sprintf("%d", response.StatusCode),
		})
	}

	if w.logger != nil {
		w.logger.Warn("APNs returned error",
			"worker_id", w.id,
			"item_id", item.ID,
			"status_code", response.StatusCode,
			"reason", response.Reason,
			"retryable", response.IsRetryable(),
			"device_token", item.Notification.DeviceToken[:8]+"...",
		)
	}
}

// getStats returns worker statistics
func (w *worker) getStats() WorkerStats {
	w.mu.RLock()
	defer w.mu.RUnlock()

	return WorkerStats{
		ID:        w.id,
		Active:    w.active,
		Processed: w.processed,
		Errors:    w.errors,
	}
}