package retry

import (
	"sync"
	"time"
)

// CircuitBreakerState represents the state of a circuit breaker
type CircuitBreakerState string

const (
	StateClosed   CircuitBreakerState = "closed"
	StateOpen     CircuitBreakerState = "open"
	StateHalfOpen CircuitBreakerState = "half_open"
)

// CircuitBreaker implements the circuit breaker pattern for APNs requests
type CircuitBreaker struct {
	mu                sync.RWMutex
	breakers          map[ErrorCategory]*CategoryBreaker
	config            CircuitBreakerConfig
	logger            Logger
	metrics           Metrics
}

// CategoryBreaker represents a circuit breaker for a specific error category
type CategoryBreaker struct {
	state           CircuitBreakerState
	failures        int64
	successes       int64
	lastFailureTime time.Time
	lastSuccessTime time.Time
	halfOpenExpiry  time.Time
	nextRetryTime   time.Time
}

// CircuitBreakerConfig holds configuration for circuit breakers
type CircuitBreakerConfig struct {
	FailureThreshold   int64         // Number of failures to open circuit
	SuccessThreshold   int64         // Number of successes in half-open to close circuit
	Timeout            time.Duration // Time to wait before trying half-open
	HalfOpenDuration   time.Duration // Max time to stay in half-open state
	SlidingWindowSize  time.Duration // Time window for counting failures
	Logger             Logger
	Metrics            Metrics
}

// NewCircuitBreaker creates a new circuit breaker
func NewCircuitBreaker(config CircuitBreakerConfig) *CircuitBreaker {
	if config.FailureThreshold == 0 {
		config.FailureThreshold = 5
	}
	if config.SuccessThreshold == 0 {
		config.SuccessThreshold = 3
	}
	if config.Timeout == 0 {
		config.Timeout = 60 * time.Second
	}
	if config.HalfOpenDuration == 0 {
		config.HalfOpenDuration = 30 * time.Second
	}
	if config.SlidingWindowSize == 0 {
		config.SlidingWindowSize = 5 * time.Minute
	}

	return &CircuitBreaker{
		breakers: make(map[ErrorCategory]*CategoryBreaker),
		config:   config,
		logger:   config.Logger,
		metrics:  config.Metrics,
	}
}

// CanExecute checks if a request can be executed for the given category
func (cb *CircuitBreaker) CanExecute(category ErrorCategory) bool {
	cb.mu.RLock()
	breaker, exists := cb.breakers[category]
	cb.mu.RUnlock()

	if !exists {
		// No breaker exists yet, allow execution
		return true
	}

	cb.mu.Lock()
	defer cb.mu.Unlock()

	now := time.Now()

	switch breaker.state {
	case StateClosed:
		// Circuit is closed, allow execution
		return true

	case StateOpen:
		// Check if timeout has passed
		if now.After(breaker.nextRetryTime) {
			// Transition to half-open
			breaker.state = StateHalfOpen
			breaker.halfOpenExpiry = now.Add(cb.config.HalfOpenDuration)
			breaker.successes = 0
			
			if cb.logger != nil {
				cb.logger.Info("Circuit breaker transitioning to half-open",
					"category", category,
				)
			}
			
			if cb.metrics != nil {
				cb.metrics.IncrementCounter("circuitbreaker.state_transition", map[string]string{
					"category": string(category),
					"from":     string(StateOpen),
					"to":       string(StateHalfOpen),
				})
			}
			
			return true
		}
		// Still in timeout period
		return false

	case StateHalfOpen:
		// Check if half-open period has expired
		if now.After(breaker.halfOpenExpiry) {
			// Half-open period expired without enough successes, go back to open
			breaker.state = StateOpen
			breaker.nextRetryTime = now.Add(cb.config.Timeout)
			
			if cb.logger != nil {
				cb.logger.Warn("Circuit breaker half-open period expired, returning to open",
					"category", category,
				)
			}
			
			return false
		}
		// Allow limited execution in half-open state
		return true

	default:
		return false
	}
}

// RecordSuccess records a successful execution
func (cb *CircuitBreaker) RecordSuccess(category ErrorCategory) {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	breaker := cb.getOrCreateBreaker(category)
	breaker.successes++
	breaker.lastSuccessTime = time.Now()

	if cb.metrics != nil {
		cb.metrics.IncrementCounter("circuitbreaker.success", map[string]string{
			"category": string(category),
			"state":    string(breaker.state),
		})
	}

	if breaker.state == StateHalfOpen {
		// Check if we have enough successes to close the circuit
		if breaker.successes >= cb.config.SuccessThreshold {
			breaker.state = StateClosed
			breaker.failures = 0
			
			if cb.logger != nil {
				cb.logger.Info("Circuit breaker closed after successful recovery",
					"category", category,
					"successes", breaker.successes,
				)
			}
			
			if cb.metrics != nil {
				cb.metrics.IncrementCounter("circuitbreaker.state_transition", map[string]string{
					"category": string(category),
					"from":     string(StateHalfOpen),
					"to":       string(StateClosed),
				})
			}
		}
	}
}

// RecordFailure records a failed execution
func (cb *CircuitBreaker) RecordFailure(category ErrorCategory) {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	breaker := cb.getOrCreateBreaker(category)
	now := time.Now()
	
	// Only count failures within the sliding window
	if now.Sub(breaker.lastFailureTime) > cb.config.SlidingWindowSize {
		breaker.failures = 1 // Reset counter for new window
	} else {
		breaker.failures++
	}
	
	breaker.lastFailureTime = now

	if cb.metrics != nil {
		cb.metrics.IncrementCounter("circuitbreaker.failure", map[string]string{
			"category": string(category),
			"state":    string(breaker.state),
		})
	}

	// Check if we should open the circuit
	if breaker.state == StateClosed && breaker.failures >= cb.config.FailureThreshold {
		breaker.state = StateOpen
		breaker.nextRetryTime = now.Add(cb.config.Timeout)
		
		if cb.logger != nil {
			cb.logger.Error("Circuit breaker opened due to failures",
				"category", category,
				"failures", breaker.failures,
				"threshold", cb.config.FailureThreshold,
			)
		}
		
		if cb.metrics != nil {
			cb.metrics.IncrementCounter("circuitbreaker.state_transition", map[string]string{
				"category": string(category),
				"from":     string(StateClosed),
				"to":       string(StateOpen),
			})
		}
	} else if breaker.state == StateHalfOpen {
		// Failure in half-open state, go back to open
		breaker.state = StateOpen
		breaker.nextRetryTime = now.Add(cb.config.Timeout)
		
		if cb.logger != nil {
			cb.logger.Warn("Circuit breaker returning to open state after half-open failure",
				"category", category,
			)
		}
		
		if cb.metrics != nil {
			cb.metrics.IncrementCounter("circuitbreaker.state_transition", map[string]string{
				"category": string(category),
				"from":     string(StateHalfOpen),
				"to":       string(StateOpen),
			})
		}
	}
}

// GetState returns the current state of all circuit breakers
func (cb *CircuitBreaker) GetState() map[ErrorCategory]CircuitBreakerInfo {
	cb.mu.RLock()
	defer cb.mu.RUnlock()

	state := make(map[ErrorCategory]CircuitBreakerInfo)
	for category, breaker := range cb.breakers {
		state[category] = CircuitBreakerInfo{
			Category:        category,
			State:           breaker.state,
			Failures:        breaker.failures,
			Successes:       breaker.successes,
			LastFailureTime: breaker.lastFailureTime,
			LastSuccessTime: breaker.lastSuccessTime,
			NextRetryTime:   breaker.nextRetryTime,
			HalfOpenExpiry:  breaker.halfOpenExpiry,
		}
	}

	return state
}

// CircuitBreakerInfo contains information about a circuit breaker
type CircuitBreakerInfo struct {
	Category        ErrorCategory       `json:"category"`
	State           CircuitBreakerState `json:"state"`
	Failures        int64              `json:"failures"`
	Successes       int64              `json:"successes"`
	LastFailureTime time.Time          `json:"last_failure_time"`
	LastSuccessTime time.Time          `json:"last_success_time"`
	NextRetryTime   time.Time          `json:"next_retry_time,omitempty"`
	HalfOpenExpiry  time.Time          `json:"half_open_expiry,omitempty"`
}

// Reset resets a specific circuit breaker or all if category is empty
func (cb *CircuitBreaker) Reset(category ErrorCategory) {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	if category == "" {
		// Reset all breakers
		for cat, breaker := range cb.breakers {
			breaker.state = StateClosed
			breaker.failures = 0
			breaker.successes = 0
			
			if cb.logger != nil {
				cb.logger.Info("Circuit breaker reset", "category", cat)
			}
		}
	} else {
		// Reset specific breaker
		if breaker, exists := cb.breakers[category]; exists {
			breaker.state = StateClosed
			breaker.failures = 0
			breaker.successes = 0
			
			if cb.logger != nil {
				cb.logger.Info("Circuit breaker reset", "category", category)
			}
		}
	}
}

// GetStats returns circuit breaker statistics
func (cb *CircuitBreaker) GetStats() CircuitBreakerStats {
	cb.mu.RLock()
	defer cb.mu.RUnlock()

	stats := CircuitBreakerStats{
		TotalBreakers: len(cb.breakers),
		ByState:       make(map[CircuitBreakerState]int),
		ByCategory:    make(map[ErrorCategory]CircuitBreakerState),
	}

	for category, breaker := range cb.breakers {
		stats.ByState[breaker.state]++
		stats.ByCategory[category] = breaker.state
	}

	return stats
}

// CircuitBreakerStats holds circuit breaker statistics
type CircuitBreakerStats struct {
	TotalBreakers int                                `json:"total_breakers"`
	ByState       map[CircuitBreakerState]int        `json:"by_state"`
	ByCategory    map[ErrorCategory]CircuitBreakerState `json:"by_category"`
}

// UpdateMetrics updates circuit breaker metrics
func (cb *CircuitBreaker) UpdateMetrics() {
	if cb.metrics == nil {
		return
	}

	cb.mu.RLock()
	defer cb.mu.RUnlock()

	stateCounts := make(map[CircuitBreakerState]int)
	for _, breaker := range cb.breakers {
		stateCounts[breaker.state]++
	}

	for state, count := range stateCounts {
		cb.metrics.RecordGauge("circuitbreaker.count_by_state", float64(count), map[string]string{
			"state": string(state),
		})
	}

	cb.metrics.RecordGauge("circuitbreaker.total_count", float64(len(cb.breakers)), nil)
}

// Private methods

func (cb *CircuitBreaker) getOrCreateBreaker(category ErrorCategory) *CategoryBreaker {
	breaker, exists := cb.breakers[category]
	if !exists {
		breaker = &CategoryBreaker{
			state: StateClosed,
		}
		cb.breakers[category] = breaker
	}
	return breaker
}

// Cleanup removes old circuit breaker entries that haven't been used recently
func (cb *CircuitBreaker) Cleanup(maxAge time.Duration) int {
	cb.mu.Lock()
	defer cb.mu.Unlock()

	cutoff := time.Now().Add(-maxAge)
	cleaned := 0

	for category, breaker := range cb.breakers {
		// Remove breakers that haven't had activity and are in closed state
		if breaker.state == StateClosed && 
		   breaker.lastFailureTime.Before(cutoff) && 
		   breaker.lastSuccessTime.Before(cutoff) {
			delete(cb.breakers, category)
			cleaned++
		}
	}

	return cleaned
}