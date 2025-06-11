package retry

import (
	"context"
	"fmt"
	"math"
	"sync"
	"time"

	"mdm-apns/apns"
)

// Handler implements sophisticated retry logic for APNs failures
type Handler struct {
	strategy         RetryStrategy
	circuitBreaker   *CircuitBreaker
	logger           Logger
	metrics          Metrics
	
	// Retry state tracking
	activeRetries    map[string]*RetryState
	mu               sync.RWMutex
	
	// Configuration
	maxConcurrentRetries int
	retryTimeouts        map[ErrorCategory]time.Duration
}

// RetryStrategy defines the retry behavior
type RetryStrategy interface {
	ShouldRetry(attempt int, err error, response *apns.Response) bool
	NextRetryDelay(attempt int, err error, response *apns.Response) time.Duration
	MaxAttempts() int
}

// ErrorCategory represents different types of errors
type ErrorCategory string

const (
	CategoryNetworkError     ErrorCategory = "network_error"
	CategoryServerError      ErrorCategory = "server_error"
	CategoryClientError      ErrorCategory = "client_error"
	CategoryRateLimit        ErrorCategory = "rate_limit"
	CategoryAuthentication   ErrorCategory = "authentication"
	CategoryInvalidToken     ErrorCategory = "invalid_token"
	CategoryPayloadError     ErrorCategory = "payload_error"
)

// RetryState tracks the state of an ongoing retry operation
type RetryState struct {
	ID              string        `json:"id"`
	Notification    *apns.Notification `json:"notification"`
	Attempt         int           `json:"attempt"`
	MaxAttempts     int           `json:"max_attempts"`
	LastError       error         `json:"last_error"`
	LastResponse    *apns.Response `json:"last_response"`
	StartTime       time.Time     `json:"start_time"`
	NextRetryTime   time.Time     `json:"next_retry_time"`
	Category        ErrorCategory `json:"category"`
	BackoffDuration time.Duration `json:"backoff_duration"`
}

// Logger interface for retry handler logging
type Logger interface {
	Info(msg string, fields ...interface{})
	Error(msg string, fields ...interface{})
	Debug(msg string, fields ...interface{})
	Warn(msg string, fields ...interface{})
}

// Metrics interface for retry handler monitoring
type Metrics interface {
	IncrementCounter(name string, tags map[string]string)
	RecordGauge(name string, value float64, tags map[string]string)
	RecordTiming(name string, duration time.Duration, tags map[string]string)
}

// Config holds configuration for the retry handler
type Config struct {
	Strategy             RetryStrategy
	CircuitBreaker       *CircuitBreaker
	Logger               Logger
	Metrics              Metrics
	MaxConcurrentRetries int
	RetryTimeouts        map[ErrorCategory]time.Duration
}

// NewHandler creates a new retry handler
func NewHandler(config Config) *Handler {
	if config.MaxConcurrentRetries == 0 {
		config.MaxConcurrentRetries = 100
	}

	if config.RetryTimeouts == nil {
		config.RetryTimeouts = map[ErrorCategory]time.Duration{
			CategoryNetworkError:   30 * time.Second,
			CategoryServerError:    60 * time.Second,
			CategoryRateLimit:      300 * time.Second, // 5 minutes
			CategoryAuthentication: 600 * time.Second, // 10 minutes
		}
	}

	return &Handler{
		strategy:             config.Strategy,
		circuitBreaker:       config.CircuitBreaker,
		logger:               config.Logger,
		metrics:              config.Metrics,
		activeRetries:        make(map[string]*RetryState),
		maxConcurrentRetries: config.MaxConcurrentRetries,
		retryTimeouts:        config.RetryTimeouts,
	}
}

// HandleFailure processes a failed notification and determines retry strategy
func (h *Handler) HandleFailure(notification *apns.Notification, err error, response *apns.Response) (*RetryState, error) {
	// Categorize the error
	category := h.categorizeError(err, response)
	
	// Check circuit breaker
	if h.circuitBreaker != nil && !h.circuitBreaker.CanExecute(category) {
		return nil, fmt.Errorf("circuit breaker open for category: %s", category)
	}

	// Check if we should retry
	if !h.strategy.ShouldRetry(1, err, response) {
		if h.logger != nil {
			h.logger.Info("Error not retryable",
				"device_token", notification.DeviceToken[:8]+"...",
				"category", category,
				"error", err.Error(),
			)
		}
		return nil, fmt.Errorf("error not retryable: %w", err)
	}

	// Check concurrent retry limit
	h.mu.RLock()
	currentRetries := len(h.activeRetries)
	h.mu.RUnlock()

	if currentRetries >= h.maxConcurrentRetries {
		return nil, fmt.Errorf("maximum concurrent retries exceeded: %d", h.maxConcurrentRetries)
	}

	// Create retry state
	retryState := &RetryState{
		ID:              h.generateRetryID(),
		Notification:    notification,
		Attempt:         1,
		MaxAttempts:     h.strategy.MaxAttempts(),
		LastError:       err,
		LastResponse:    response,
		StartTime:       time.Now(),
		Category:        category,
		BackoffDuration: h.strategy.NextRetryDelay(1, err, response),
	}
	retryState.NextRetryTime = time.Now().Add(retryState.BackoffDuration)

	// Store retry state
	h.mu.Lock()
	h.activeRetries[retryState.ID] = retryState
	h.mu.Unlock()

	// Record metrics
	if h.metrics != nil {
		h.metrics.IncrementCounter("retry.initiated", map[string]string{
			"category": string(category),
		})
		h.metrics.RecordGauge("retry.active_count", float64(len(h.activeRetries)), nil)
	}

	if h.logger != nil {
		h.logger.Info("Retry initiated",
			"retry_id", retryState.ID,
			"device_token", notification.DeviceToken[:8]+"...",
			"category", category,
			"attempt", retryState.Attempt,
			"next_retry", retryState.NextRetryTime,
		)
	}

	return retryState, nil
}

// ProcessRetry processes a retry attempt
func (h *Handler) ProcessRetry(ctx context.Context, client *apns.Client, retryID string) (*apns.Response, error) {
	h.mu.RLock()
	retryState, exists := h.activeRetries[retryID]
	h.mu.RUnlock()

	if !exists {
		return nil, fmt.Errorf("retry state not found: %s", retryID)
	}

	// Check if it's time to retry
	if time.Now().Before(retryState.NextRetryTime) {
		return nil, fmt.Errorf("retry not ready yet, next retry at: %s", retryState.NextRetryTime)
	}

	// Check circuit breaker
	if h.circuitBreaker != nil && !h.circuitBreaker.CanExecute(retryState.Category) {
		h.removeRetryState(retryID)
		return nil, fmt.Errorf("circuit breaker open for category: %s", retryState.Category)
	}

	// Create timeout context
	timeout := h.retryTimeouts[retryState.Category]
	if timeout == 0 {
		timeout = 30 * time.Second // Default timeout
	}
	
	retryCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	// Attempt retry
	startTime := time.Now()
	response, err := client.Send(retryCtx, retryState.Notification)
	duration := time.Since(startTime)

	// Record circuit breaker result
	if h.circuitBreaker != nil {
		if err != nil || (response != nil && !response.IsSuccess()) {
			h.circuitBreaker.RecordFailure(retryState.Category)
		} else {
			h.circuitBreaker.RecordSuccess(retryState.Category)
		}
	}

	// Record metrics
	if h.metrics != nil {
		h.metrics.RecordTiming("retry.attempt_duration", duration, map[string]string{
			"category": string(retryState.Category),
			"attempt":  fmt.Sprintf("%d", retryState.Attempt),
		})
	}

	if err != nil || (response != nil && !response.IsSuccess()) {
		// Retry failed
		return h.handleRetryFailure(retryState, err, response)
	}

	// Retry succeeded
	h.handleRetrySuccess(retryState, response)
	return response, nil
}

// GetActiveRetries returns information about active retries
func (h *Handler) GetActiveRetries() []*RetryState {
	h.mu.RLock()
	defer h.mu.RUnlock()

	retries := make([]*RetryState, 0, len(h.activeRetries))
	for _, state := range h.activeRetries {
		retries = append(retries, state)
	}

	return retries
}

// GetRetryStats returns retry handler statistics
func (h *Handler) GetRetryStats() RetryStats {
	h.mu.RLock()
	defer h.mu.RUnlock()

	stats := RetryStats{
		ActiveRetries:     len(h.activeRetries),
		MaxConcurrentRetries: h.maxConcurrentRetries,
		RetriesByCategory: make(map[ErrorCategory]int),
		RetriesByAttempt:  make(map[int]int),
	}

	for _, state := range h.activeRetries {
		stats.RetriesByCategory[state.Category]++
		stats.RetriesByAttempt[state.Attempt]++
	}

	return stats
}

// RetryStats holds retry handler statistics
type RetryStats struct {
	ActiveRetries         int                    `json:"active_retries"`
	MaxConcurrentRetries  int                    `json:"max_concurrent_retries"`
	RetriesByCategory     map[ErrorCategory]int  `json:"retries_by_category"`
	RetriesByAttempt      map[int]int           `json:"retries_by_attempt"`
}

// CleanupExpiredRetries removes expired retry states
func (h *Handler) CleanupExpiredRetries(maxAge time.Duration) int {
	h.mu.Lock()
	defer h.mu.Unlock()

	cutoff := time.Now().Add(-maxAge)
	cleaned := 0

	for id, state := range h.activeRetries {
		if state.StartTime.Before(cutoff) {
			delete(h.activeRetries, id)
			cleaned++
		}
	}

	if h.metrics != nil && cleaned > 0 {
		h.metrics.IncrementCounter("retry.cleaned_up", map[string]string{
			"count": fmt.Sprintf("%d", cleaned),
		})
	}

	return cleaned
}

// Private methods

func (h *Handler) categorizeError(err error, response *apns.Response) ErrorCategory {
	if response != nil {
		switch response.StatusCode {
		case 400:
			if response.Reason == "BadDeviceToken" {
				return CategoryInvalidToken
			}
			return CategoryPayloadError
		case 403:
			return CategoryAuthentication
		case 410:
			return CategoryInvalidToken
		case 413:
			return CategoryPayloadError
		case 429:
			return CategoryRateLimit
		case 500, 502, 503, 504:
			return CategoryServerError
		}
	}

	if err != nil {
		// Analyze error message/type to categorize network errors
		// This is simplified - in reality, you'd check specific error types
		return CategoryNetworkError
	}

	return CategoryClientError
}

func (h *Handler) handleRetryFailure(retryState *RetryState, err error, response *apns.Response) (*apns.Response, error) {
	retryState.Attempt++
	retryState.LastError = err
	retryState.LastResponse = response

	// Check if we should continue retrying
	if retryState.Attempt >= retryState.MaxAttempts || 
	   !h.strategy.ShouldRetry(retryState.Attempt, err, response) {
		
		// Max attempts reached or error not retryable
		h.removeRetryState(retryState.ID)
		
		if h.metrics != nil {
			h.metrics.IncrementCounter("retry.exhausted", map[string]string{
				"category": string(retryState.Category),
				"reason":   "max_attempts",
			})
		}
		
		if h.logger != nil {
			h.logger.Error("Retry exhausted",
				"retry_id", retryState.ID,
				"device_token", retryState.Notification.DeviceToken[:8]+"...",
				"attempts", retryState.Attempt,
				"error", err.Error(),
			)
		}
		
		return response, fmt.Errorf("retry exhausted after %d attempts: %w", retryState.Attempt, err)
	}

	// Schedule next retry
	retryState.BackoffDuration = h.strategy.NextRetryDelay(retryState.Attempt, err, response)
	retryState.NextRetryTime = time.Now().Add(retryState.BackoffDuration)

	if h.metrics != nil {
		h.metrics.IncrementCounter("retry.failed_attempt", map[string]string{
			"category": string(retryState.Category),
			"attempt":  fmt.Sprintf("%d", retryState.Attempt),
		})
	}

	if h.logger != nil {
		h.logger.Warn("Retry attempt failed",
			"retry_id", retryState.ID,
			"device_token", retryState.Notification.DeviceToken[:8]+"...",
			"attempt", retryState.Attempt,
			"next_retry", retryState.NextRetryTime,
			"error", err.Error(),
		)
	}

	return response, fmt.Errorf("retry attempt %d failed: %w", retryState.Attempt, err)
}

func (h *Handler) handleRetrySuccess(retryState *RetryState, response *apns.Response) {
	h.removeRetryState(retryState.ID)

	if h.metrics != nil {
		h.metrics.IncrementCounter("retry.succeeded", map[string]string{
			"category": string(retryState.Category),
			"attempt":  fmt.Sprintf("%d", retryState.Attempt),
		})
		h.metrics.RecordTiming("retry.total_duration", time.Since(retryState.StartTime), map[string]string{
			"category": string(retryState.Category),
		})
	}

	if h.logger != nil {
		h.logger.Info("Retry succeeded",
			"retry_id", retryState.ID,
			"device_token", retryState.Notification.DeviceToken[:8]+"...",
			"attempts", retryState.Attempt,
			"total_duration", time.Since(retryState.StartTime),
		)
	}
}

func (h *Handler) removeRetryState(retryID string) {
	h.mu.Lock()
	delete(h.activeRetries, retryID)
	h.mu.Unlock()

	if h.metrics != nil {
		h.metrics.RecordGauge("retry.active_count", float64(len(h.activeRetries)), nil)
	}
}

func (h *Handler) generateRetryID() string {
	return fmt.Sprintf("retry_%d_%d", time.Now().UnixNano(), time.Now().Nanosecond())
}

// SmartRetryStrategy implements an intelligent retry strategy
type SmartRetryStrategy struct {
	baseDelay    time.Duration
	maxDelay     time.Duration
	maxAttempts  int
	multiplier   float64
	jitter       float64
}

// NewSmartRetryStrategy creates a new smart retry strategy
func NewSmartRetryStrategy(baseDelay, maxDelay time.Duration, maxAttempts int) *SmartRetryStrategy {
	return &SmartRetryStrategy{
		baseDelay:   baseDelay,
		maxDelay:    maxDelay,
		maxAttempts: maxAttempts,
		multiplier:  2.0,
		jitter:      0.1,
	}
}

// ShouldRetry determines if a request should be retried
func (s *SmartRetryStrategy) ShouldRetry(attempt int, err error, response *apns.Response) bool {
	if attempt >= s.maxAttempts {
		return false
	}

	// Don't retry for certain error conditions
	if response != nil {
		switch response.StatusCode {
		case 400, 403, 410, 413:
			// Client errors - don't retry
			return false
		case 429, 500, 502, 503, 504:
			// Server errors and rate limits - retry
			return true
		}
	}

	// Retry network errors
	return err != nil
}

// NextRetryDelay calculates the next retry delay
func (s *SmartRetryStrategy) NextRetryDelay(attempt int, err error, response *apns.Response) time.Duration {
	// Base exponential backoff
	delay := time.Duration(float64(s.baseDelay) * math.Pow(s.multiplier, float64(attempt-1)))
	
	// Apply jitter
	if s.jitter > 0 {
		jitterAmount := float64(delay) * s.jitter
		jitter := time.Duration(jitterAmount * (2*time.Now().Sub(time.Unix(0, 0)).Seconds() - 1))
		delay += jitter
	}
	
	// Apply category-specific adjustments
	if response != nil {
		switch response.StatusCode {
		case 429:
			// Rate limit - use longer delay
			delay = delay * 3
		case 500, 502, 503, 504:
			// Server errors - moderate delay
			delay = delay * 2
		}
	}
	
	// Cap at maximum delay
	if delay > s.maxDelay {
		delay = s.maxDelay
	}
	
	return delay
}

// MaxAttempts returns the maximum number of retry attempts
func (s *SmartRetryStrategy) MaxAttempts() int {
	return s.maxAttempts
}