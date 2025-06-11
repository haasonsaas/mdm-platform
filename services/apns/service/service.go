package service

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"mdm-apns/apns"
	"mdm-apns/cert"
	"mdm-apns/feedback"
	"mdm-apns/queue"
	"mdm-apns/retry"
)

// APNsService provides a high-level interface for MDM push notifications
type APNsService struct {
	client          *apns.Client
	certManager     *cert.Manager
	queue           *queue.Queue
	processor       *queue.Processor
	feedbackService *feedback.Service
	retryHandler    *retry.Handler
	logger          Logger
	metrics         Metrics
	
	// Service state
	running bool
	config  Config
}

// Config holds configuration for the APNs service
type Config struct {
	// APNs configuration
	Environment     apns.APNsEnvironment
	Topic           string
	CertificatePath string
	PrivateKeyPath  string
	
	// Queue configuration
	MaxQueueSize    int
	Concurrency     int
	
	// Rate limiting
	RateLimit       float64 // requests per second
	BurstLimit      float64
	
	// Retry configuration
	MaxRetryAttempts int
	BaseRetryDelay   time.Duration
	MaxRetryDelay    time.Duration
	
	// Certificate management
	AutoRenewal      bool
	RenewalThreshold time.Duration
	
	// Logging and monitoring
	Logger  Logger
	Metrics Metrics
}

// Logger interface for service logging
type Logger interface {
	Info(msg string, fields ...interface{})
	Error(msg string, fields ...interface{})
	Debug(msg string, fields ...interface{})
	Warn(msg string, fields ...interface{})
}

// Metrics interface for service monitoring
type Metrics interface {
	IncrementCounter(name string, tags map[string]string)
	RecordGauge(name string, value float64, tags map[string]string)
	RecordTiming(name string, duration time.Duration, tags map[string]string)
}

// NewAPNsService creates a new APNs service
func NewAPNsService(config Config) (*APNsService, error) {
	// Set defaults
	if config.MaxQueueSize == 0 {
		config.MaxQueueSize = 10000
	}
	if config.Concurrency == 0 {
		config.Concurrency = 5
	}
	if config.RateLimit == 0 {
		config.RateLimit = 100 // 100 requests per second
	}
	if config.BurstLimit == 0 {
		config.BurstLimit = 200
	}
	if config.MaxRetryAttempts == 0 {
		config.MaxRetryAttempts = 3
	}
	if config.BaseRetryDelay == 0 {
		config.BaseRetryDelay = time.Second
	}
	if config.MaxRetryDelay == 0 {
		config.MaxRetryDelay = 30 * time.Second
	}
	if config.RenewalThreshold == 0 {
		config.RenewalThreshold = 30 * 24 * time.Hour // 30 days
	}

	// Create certificate manager
	certConfig := cert.Config{
		CertificatePath:  config.CertificatePath,
		PrivateKeyPath:   config.PrivateKeyPath,
		Logger:           config.Logger,
		Storage:          cert.NewFileStorage("/tmp/mdm-certs", 10),
		RenewalThreshold: config.RenewalThreshold,
		AutoRenewal:      config.AutoRenewal,
	}
	
	certManager, err := cert.NewManager(certConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create certificate manager: %w", err)
	}

	// Get certificate for APNs client
	certificate, err := certManager.GetCertificate()
	if err != nil {
		return nil, fmt.Errorf("failed to get certificate: %w", err)
	}

	// Create APNs client
	clientConfig := apns.ClientConfig{
		Environment:    config.Environment,
		Certificate:    *certificate,
		MaxConnections: config.Concurrency * 2,
		Timeout:        30 * time.Second,
		Logger:         config.Logger,
		Metrics:        config.Metrics,
	}
	
	client, err := apns.NewClient(clientConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create APNs client: %w", err)
	}

	// Create rate limiter
	rateLimiter := queue.NewAdaptiveRateLimiter(config.RateLimit, config.BurstLimit)

	// Create queue
	queueConfig := queue.Config{
		MaxSize:     config.MaxQueueSize,
		Logger:      config.Logger,
		Metrics:     config.Metrics,
		RateLimiter: rateLimiter,
	}
	
	notificationQueue, err := queue.NewQueue(queueConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create queue: %w", err)
	}

	// Create processor
	processorConfig := queue.ProcessorConfig{
		Queue:       notificationQueue,
		Client:      client,
		Concurrency: config.Concurrency,
		Logger:      config.Logger,
		Metrics:     config.Metrics,
	}
	
	processor := queue.NewProcessor(processorConfig)

	// Create retry handler
	retryStrategy := retry.NewSmartRetryStrategy(
		config.BaseRetryDelay,
		config.MaxRetryDelay,
		config.MaxRetryAttempts,
	)
	
	circuitBreaker := retry.NewCircuitBreaker(retry.CircuitBreakerConfig{
		FailureThreshold: 5,
		SuccessThreshold: 3,
		Timeout:         60 * time.Second,
		Logger:          config.Logger,
		Metrics:         config.Metrics,
	})
	
	retryConfig := retry.Config{
		Strategy:             retryStrategy,
		CircuitBreaker:       circuitBreaker,
		Logger:               config.Logger,
		Metrics:              config.Metrics,
		MaxConcurrentRetries: 50,
	}
	
	retryHandler := retry.NewHandler(retryConfig)

	// Create feedback service
	feedbackConfig := feedback.Config{
		Client:        client,
		Logger:        config.Logger,
		Metrics:       config.Metrics,
		CheckInterval: 5 * time.Minute,
	}
	
	feedbackService := feedback.NewService(feedbackConfig)

	return &APNsService{
		client:          client,
		certManager:     certManager,
		queue:           notificationQueue,
		processor:       processor,
		feedbackService: feedbackService,
		retryHandler:    retryHandler,
		logger:          config.Logger,
		metrics:         config.Metrics,
		config:          config,
	}, nil
}

// Start starts the APNs service
func (s *APNsService) Start(ctx context.Context) error {
	if s.running {
		return fmt.Errorf("service is already running")
	}

	// Start certificate renewal monitoring
	if s.config.AutoRenewal {
		s.certManager.StartRenewalMonitor(24 * time.Hour)
	}

	// Start processor
	if err := s.processor.Start(ctx); err != nil {
		return fmt.Errorf("failed to start processor: %w", err)
	}

	// Start feedback service
	if err := s.feedbackService.Start(ctx); err != nil {
		return fmt.Errorf("failed to start feedback service: %w", err)
	}

	s.running = true

	if s.logger != nil {
		s.logger.Info("APNs service started",
			"environment", s.config.Environment,
			"topic", s.config.Topic,
			"concurrency", s.config.Concurrency,
		)
	}

	return nil
}

// Stop stops the APNs service
func (s *APNsService) Stop() error {
	if !s.running {
		return nil
	}

	// Stop processor
	if err := s.processor.Stop(); err != nil && s.logger != nil {
		s.logger.Error("Failed to stop processor", "error", err)
	}

	// Stop feedback service
	if err := s.feedbackService.Stop(); err != nil && s.logger != nil {
		s.logger.Error("Failed to stop feedback service", "error", err)
	}

	// Close client
	if err := s.client.Close(); err != nil && s.logger != nil {
		s.logger.Error("Failed to close client", "error", err)
	}

	s.running = false

	if s.logger != nil {
		s.logger.Info("APNs service stopped")
	}

	return nil
}

// SendNotification sends a push notification to a device
func (s *APNsService) SendNotification(ctx context.Context, request NotificationRequest) (*NotificationResponse, error) {
	// Validate request
	if err := s.validateRequest(request); err != nil {
		return nil, fmt.Errorf("invalid request: %w", err)
	}

	// Check if token is valid
	if !s.feedbackService.IsTokenValid(request.DeviceToken) {
		return &NotificationResponse{
			ID:        generateRequestID(),
			Status:    StatusInvalidToken,
			Error:     "device token is invalid",
			Timestamp: time.Now(),
		}, nil
	}

	// Create APNs notification
	notification := &apns.Notification{
		DeviceToken: request.DeviceToken,
		Topic:       s.getTopicForRequest(request),
		Payload:     request.Payload,
		Priority:    request.Priority,
		PushType:    "mdm",
	}

	if request.Expiration != nil {
		notification.Expiration = request.Expiration
	}

	// Queue notification
	queuePriority := s.mapPriorityToQueuePriority(request.Priority)
	queueOptions := []queue.EnqueueOption{
		queue.WithMaxAttempts(s.config.MaxRetryAttempts),
		queue.WithMetadata(map[string]interface{}{
			"request_id": generateRequestID(),
			"device_id":  request.DeviceID,
		}),
	}

	if request.ScheduledTime != nil {
		queueOptions = append(queueOptions, queue.WithScheduledTime(*request.ScheduledTime))
	}

	queueItem, err := s.queue.Enqueue(notification, queuePriority, queueOptions...)
	if err != nil {
		return nil, fmt.Errorf("failed to queue notification: %w", err)
	}

	return &NotificationResponse{
		ID:        queueItem.ID,
		Status:    StatusQueued,
		QueuedAt:  queueItem.CreatedAt,
		Timestamp: time.Now(),
	}, nil
}

// SendBatchNotifications sends multiple notifications
func (s *APNsService) SendBatchNotifications(ctx context.Context, requests []NotificationRequest) ([]*NotificationResponse, error) {
	responses := make([]*NotificationResponse, len(requests))
	
	for i, request := range requests {
		response, err := s.SendNotification(ctx, request)
		if err != nil {
			responses[i] = &NotificationResponse{
				ID:        generateRequestID(),
				Status:    StatusError,
				Error:     err.Error(),
				Timestamp: time.Now(),
			}
		} else {
			responses[i] = response
		}
	}

	return responses, nil
}

// GetNotificationStatus returns the status of a notification
func (s *APNsService) GetNotificationStatus(notificationID string) (*NotificationStatusResponse, error) {
	// This would typically query a database or cache for notification status
	// For now, we'll return basic queue information
	return &NotificationStatusResponse{
		ID:        notificationID,
		Status:    StatusProcessing, // This would be looked up
		Timestamp: time.Now(),
	}, nil
}

// GetServiceStats returns service statistics
func (s *APNsService) GetServiceStats() ServiceStats {
	queueStats := s.queue.Stats()
	processorStats := s.processor.GetStats()
	feedbackStats := s.feedbackService.GetStats()
	connectionStats := s.client.ConnectionStats()
	certInfo := s.certManager.GetExpirationInfo()

	return ServiceStats{
		Running:              s.running,
		QueueSize:           queueStats.TotalItems,
		ProcessorStats:      processorStats,
		FeedbackStats:       feedbackStats,
		ConnectionStats:     connectionStats,
		CertificateInfo:     certInfo,
		InvalidTokenCount:   feedbackStats.InvalidTokenCount,
	}
}

// Request and Response types

// NotificationRequest represents a push notification request
type NotificationRequest struct {
	DeviceToken   string                 `json:"device_token"`
	DeviceID      string                 `json:"device_id,omitempty"`
	Payload       map[string]interface{} `json:"payload"`
	Priority      int                    `json:"priority,omitempty"`
	Expiration    *time.Time             `json:"expiration,omitempty"`
	ScheduledTime *time.Time             `json:"scheduled_time,omitempty"`
	Topic         string                 `json:"topic,omitempty"`
}

// NotificationResponse represents a push notification response
type NotificationResponse struct {
	ID        string               `json:"id"`
	Status    NotificationStatus   `json:"status"`
	QueuedAt  time.Time           `json:"queued_at,omitempty"`
	SentAt    *time.Time          `json:"sent_at,omitempty"`
	Error     string              `json:"error,omitempty"`
	Timestamp time.Time           `json:"timestamp"`
}

// NotificationStatus represents the status of a notification
type NotificationStatus string

const (
	StatusQueued       NotificationStatus = "queued"
	StatusProcessing   NotificationStatus = "processing"
	StatusSent         NotificationStatus = "sent"
	StatusFailed       NotificationStatus = "failed"
	StatusInvalidToken NotificationStatus = "invalid_token"
	StatusError        NotificationStatus = "error"
)

// NotificationStatusResponse provides detailed status information
type NotificationStatusResponse struct {
	ID           string             `json:"id"`
	Status       NotificationStatus `json:"status"`
	Attempts     int               `json:"attempts"`
	LastAttempt  *time.Time        `json:"last_attempt,omitempty"`
	NextRetry    *time.Time        `json:"next_retry,omitempty"`
	Error        string            `json:"error,omitempty"`
	APNsResponse *apns.Response    `json:"apns_response,omitempty"`
	Timestamp    time.Time         `json:"timestamp"`
}

// ServiceStats provides service statistics
type ServiceStats struct {
	Running           bool                    `json:"running"`
	QueueSize         int                     `json:"queue_size"`
	ProcessorStats    queue.ProcessorStats    `json:"processor_stats"`
	FeedbackStats     feedback.FeedbackStats  `json:"feedback_stats"`
	ConnectionStats   apns.ConnectionStats    `json:"connection_stats"`
	CertificateInfo   cert.ExpirationInfo     `json:"certificate_info"`
	InvalidTokenCount int                     `json:"invalid_token_count"`
}

// Helper methods

func (s *APNsService) validateRequest(request NotificationRequest) error {
	if request.DeviceToken == "" {
		return fmt.Errorf("device token is required")
	}
	
	if len(request.DeviceToken) != 64 {
		return fmt.Errorf("device token must be 64 characters long")
	}
	
	if request.Payload == nil {
		return fmt.Errorf("payload is required")
	}

	// Validate payload size
	payloadBytes, err := json.Marshal(request.Payload)
	if err != nil {
		return fmt.Errorf("invalid payload: %w", err)
	}
	
	if len(payloadBytes) > 4096 {
		return fmt.Errorf("payload too large: %d bytes (max 4096)", len(payloadBytes))
	}

	return nil
}

func (s *APNsService) getTopicForRequest(request NotificationRequest) string {
	if request.Topic != "" {
		return request.Topic
	}
	return s.config.Topic
}

func (s *APNsService) mapPriorityToQueuePriority(priority int) queue.Priority {
	switch priority {
	case 10:
		return queue.PriorityHigh
	case 5:
		return queue.PriorityNormal
	default:
		return queue.PriorityNormal
	}
}

func generateRequestID() string {
	return fmt.Sprintf("req_%d_%d", time.Now().UnixNano(), time.Now().Nanosecond())
}