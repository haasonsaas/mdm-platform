package feedback

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"mdm-apns/apns"
)

// Service handles APNs feedback processing and invalid token management
type Service struct {
	client           *apns.Client
	tokenManager     TokenManager
	logger           Logger
	metrics          Metrics
	
	// Feedback processing
	feedbackHandler  FeedbackHandler
	invalidTokens    map[string]*InvalidToken
	mu               sync.RWMutex
	
	// Processing state
	running          bool
	stopChan         chan struct{}
	processingTicker *time.Ticker
}

// TokenManager interface for managing device tokens
type TokenManager interface {
	InvalidateToken(deviceToken string, reason InvalidationReason, timestamp time.Time) error
	IsTokenValid(deviceToken string) bool
	GetTokenInfo(deviceToken string) (*TokenInfo, error)
	CleanupExpiredTokens(olderThan time.Duration) error
}

// FeedbackHandler processes feedback from various sources
type FeedbackHandler interface {
	ProcessAPNsResponse(response *apns.Response, deviceToken string) error
	ProcessManualInvalidation(deviceToken string, reason string) error
}

// InvalidationReason represents why a token was invalidated
type InvalidationReason string

const (
	ReasonAPNsError       InvalidationReason = "apns_error"
	ReasonInvalidToken    InvalidationReason = "invalid_token"
	ReasonUnregistered    InvalidationReason = "unregistered"
	ReasonExpired         InvalidationReason = "expired"
	ReasonManual          InvalidationReason = "manual"
	ReasonTooManyRequests InvalidationReason = "too_many_requests"
)

// InvalidToken represents an invalid device token
type InvalidToken struct {
	DeviceToken   string             `json:"device_token"`
	Reason        InvalidationReason `json:"reason"`
	InvalidatedAt time.Time          `json:"invalidated_at"`
	LastSeen      time.Time          `json:"last_seen"`
	ErrorCount    int                `json:"error_count"`
	Details       string             `json:"details,omitempty"`
}

// TokenInfo contains information about a device token
type TokenInfo struct {
	DeviceToken   string    `json:"device_token"`
	IsValid       bool      `json:"is_valid"`
	LastSeen      time.Time `json:"last_seen"`
	LastError     string    `json:"last_error,omitempty"`
	ErrorCount    int       `json:"error_count"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// Logger interface for feedback service logging
type Logger interface {
	Info(msg string, fields ...interface{})
	Error(msg string, fields ...interface{})
	Debug(msg string, fields ...interface{})
	Warn(msg string, fields ...interface{})
}

// Metrics interface for feedback service monitoring
type Metrics interface {
	IncrementCounter(name string, tags map[string]string)
	RecordGauge(name string, value float64, tags map[string]string)
}

// Config holds configuration for the feedback service
type Config struct {
	Client          *apns.Client
	TokenManager    TokenManager
	FeedbackHandler FeedbackHandler
	Logger          Logger
	Metrics         Metrics
	CheckInterval   time.Duration
}

// NewService creates a new feedback service
func NewService(config Config) *Service {
	if config.CheckInterval == 0 {
		config.CheckInterval = 5 * time.Minute
	}

	return &Service{
		client:          config.Client,
		tokenManager:    config.TokenManager,
		feedbackHandler: config.FeedbackHandler,
		logger:          config.Logger,
		metrics:         config.Metrics,
		invalidTokens:   make(map[string]*InvalidToken),
		stopChan:        make(chan struct{}),
		processingTicker: time.NewTicker(config.CheckInterval),
	}
}

// Start begins the feedback service
func (s *Service) Start(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.running {
		return nil
	}

	s.running = true

	// Start background processing
	go s.processingLoop(ctx)

	if s.logger != nil {
		s.logger.Info("Feedback service started")
	}

	return nil
}

// Stop stops the feedback service
func (s *Service) Stop() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if !s.running {
		return nil
	}

	s.running = false
	close(s.stopChan)
	s.processingTicker.Stop()

	if s.logger != nil {
		s.logger.Info("Feedback service stopped")
	}

	return nil
}

// ProcessAPNsResponse processes an APNs response for feedback
func (s *Service) ProcessAPNsResponse(response *apns.Response, deviceToken string) error {
	if response.IsSuccess() {
		// Update last seen for successful responses
		return s.recordSuccessfulDelivery(deviceToken)
	}

	// Handle error responses
	reason := s.mapAPNsErrorToReason(response.StatusCode, response.Reason)
	
	switch response.StatusCode {
	case 400:
		// Bad request - could be invalid token format
		if response.Reason == "BadDeviceToken" {
			return s.invalidateToken(deviceToken, ReasonInvalidToken, response.Reason)
		}
	case 410:
		// Unregistered - device token is no longer valid
		return s.invalidateToken(deviceToken, ReasonUnregistered, response.Reason)
	case 413:
		// Payload too large
		return s.recordTemporaryError(deviceToken, response.Reason)
	case 429:
		// Too many requests
		return s.handleRateLimit(deviceToken, response)
	case 500, 502, 503:
		// Server errors - temporary, don't invalidate token
		return s.recordTemporaryError(deviceToken, response.Reason)
	default:
		// Other errors
		return s.recordError(deviceToken, reason, response.Reason)
	}

	return nil
}

// InvalidateToken manually invalidates a device token
func (s *Service) InvalidateToken(deviceToken string, reason InvalidationReason, details string) error {
	return s.invalidateToken(deviceToken, reason, details)
}

// IsTokenValid checks if a device token is valid
func (s *Service) IsTokenValid(deviceToken string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()

	// Check local invalid tokens first
	if _, exists := s.invalidTokens[deviceToken]; exists {
		return false
	}

	// Check with token manager
	if s.tokenManager != nil {
		return s.tokenManager.IsTokenValid(deviceToken)
	}

	return true
}

// GetInvalidTokens returns a list of invalid tokens
func (s *Service) GetInvalidTokens() []*InvalidToken {
	s.mu.RLock()
	defer s.mu.RUnlock()

	tokens := make([]*InvalidToken, 0, len(s.invalidTokens))
	for _, token := range s.invalidTokens {
		tokens = append(tokens, token)
	}

	return tokens
}

// GetStats returns feedback service statistics
func (s *Service) GetStats() FeedbackStats {
	s.mu.RLock()
	defer s.mu.RUnlock()

	stats := FeedbackStats{
		Running:              s.running,
		InvalidTokenCount:    len(s.invalidTokens),
		InvalidTokensByReason: make(map[InvalidationReason]int),
	}

	for _, token := range s.invalidTokens {
		stats.InvalidTokensByReason[token.Reason]++
	}

	return stats
}

// FeedbackStats holds feedback service statistics
type FeedbackStats struct {
	Running                bool                           `json:"running"`
	InvalidTokenCount      int                            `json:"invalid_token_count"`
	InvalidTokensByReason  map[InvalidationReason]int     `json:"invalid_tokens_by_reason"`
}

// Private methods

func (s *Service) processingLoop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.stopChan:
			return
		case <-s.processingTicker.C:
			s.performPeriodicTasks()
		}
	}
}

func (s *Service) performPeriodicTasks() {
	// Clean up old invalid tokens
	s.cleanupOldInvalidTokens()
	
	// Update metrics
	s.updateMetrics()
	
	// Clean up expired tokens in token manager
	if s.tokenManager != nil {
		if err := s.tokenManager.CleanupExpiredTokens(30 * 24 * time.Hour); err != nil && s.logger != nil {
			s.logger.Error("Failed to cleanup expired tokens", "error", err)
		}
	}
}

func (s *Service) invalidateToken(deviceToken string, reason InvalidationReason, details string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now()
	
	// Add to local invalid tokens
	s.invalidTokens[deviceToken] = &InvalidToken{
		DeviceToken:   deviceToken,
		Reason:        reason,
		InvalidatedAt: now,
		LastSeen:      now,
		ErrorCount:    1,
		Details:       details,
	}

	// Invalidate in token manager
	if s.tokenManager != nil {
		if err := s.tokenManager.InvalidateToken(deviceToken, reason, now); err != nil {
			if s.logger != nil {
				s.logger.Error("Failed to invalidate token in token manager", 
					"error", err, 
					"device_token", deviceToken[:8]+"...",
				)
			}
			return err
		}
	}

	// Process through feedback handler
	if s.feedbackHandler != nil {
		if err := s.feedbackHandler.ProcessAPNsResponse(nil, deviceToken); err != nil && s.logger != nil {
			s.logger.Error("Feedback handler error", "error", err)
		}
	}

	// Record metrics
	if s.metrics != nil {
		s.metrics.IncrementCounter("feedback.tokens_invalidated", map[string]string{
			"reason": string(reason),
		})
	}

	if s.logger != nil {
		s.logger.Warn("Device token invalidated",
			"device_token", deviceToken[:8]+"...",
			"reason", reason,
			"details", details,
		)
	}

	return nil
}

func (s *Service) recordSuccessfulDelivery(deviceToken string) error {
	if s.tokenManager != nil {
		// Update last seen time for successful delivery
		// This would be implemented in the token manager
	}

	if s.metrics != nil {
		s.metrics.IncrementCounter("feedback.successful_deliveries", nil)
	}

	return nil
}

func (s *Service) recordTemporaryError(deviceToken string, details string) error {
	// Don't invalidate token for temporary errors
	if s.logger != nil {
		s.logger.Debug("Temporary error recorded",
			"device_token", deviceToken[:8]+"...",
			"details", details,
		)
	}

	if s.metrics != nil {
		s.metrics.IncrementCounter("feedback.temporary_errors", nil)
	}

	return nil
}

func (s *Service) recordError(deviceToken string, reason InvalidationReason, details string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	// Check if we already have this token as invalid
	if existing, exists := s.invalidTokens[deviceToken]; exists {
		existing.ErrorCount++
		existing.LastSeen = time.Now()
		existing.Details = details
	} else {
		// Record error but don't immediately invalidate
		if s.logger != nil {
			s.logger.Warn("Error recorded for device token",
				"device_token", deviceToken[:8]+"...",
				"reason", reason,
				"details", details,
			)
		}
	}

	if s.metrics != nil {
		s.metrics.IncrementCounter("feedback.errors_recorded", map[string]string{
			"reason": string(reason),
		})
	}

	return nil
}

func (s *Service) handleRateLimit(deviceToken string, response *apns.Response) error {
	// For rate limiting, we should back off but not invalidate the token
	if s.logger != nil {
		s.logger.Warn("Rate limit hit for device token",
			"device_token", deviceToken[:8]+"...",
			"retry_after", response.ErrorDetails["retry-after"],
		)
	}

	if s.metrics != nil {
		s.metrics.IncrementCounter("feedback.rate_limits", nil)
	}

	return nil
}

func (s *Service) mapAPNsErrorToReason(statusCode int, reason string) InvalidationReason {
	switch statusCode {
	case 400:
		if reason == "BadDeviceToken" {
			return ReasonInvalidToken
		}
		return ReasonAPNsError
	case 410:
		return ReasonUnregistered
	case 429:
		return ReasonTooManyRequests
	default:
		return ReasonAPNsError
	}
}

func (s *Service) cleanupOldInvalidTokens() {
	s.mu.Lock()
	defer s.mu.Unlock()

	cutoff := time.Now().Add(-7 * 24 * time.Hour) // Remove tokens older than 7 days
	
	for token, invalidToken := range s.invalidTokens {
		if invalidToken.InvalidatedAt.Before(cutoff) {
			delete(s.invalidTokens, token)
		}
	}
}

func (s *Service) updateMetrics() {
	if s.metrics == nil {
		return
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	s.metrics.RecordGauge("feedback.invalid_tokens_total", float64(len(s.invalidTokens)), nil)
	
	// Count by reason
	reasonCounts := make(map[InvalidationReason]int)
	for _, token := range s.invalidTokens {
		reasonCounts[token.Reason]++
	}
	
	for reason, count := range reasonCounts {
		s.metrics.RecordGauge("feedback.invalid_tokens_by_reason", float64(count), map[string]string{
			"reason": string(reason),
		})
	}
}