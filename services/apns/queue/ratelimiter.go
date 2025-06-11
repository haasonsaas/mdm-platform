package queue

import (
	"sync"
	"time"
)

// RateLimiter implements token bucket rate limiting for APNs requests
type RateLimiter struct {
	mu       sync.Mutex
	tokens   float64
	capacity float64
	rate     float64    // tokens per second
	lastTime time.Time
}

// NewRateLimiter creates a new rate limiter
func NewRateLimiter(rate float64, capacity float64) *RateLimiter {
	return &RateLimiter{
		tokens:   capacity,
		capacity: capacity,
		rate:     rate,
		lastTime: time.Now(),
	}
}

// Allow checks if a request is allowed under the current rate limit
func (rl *RateLimiter) Allow() bool {
	return rl.AllowN(1)
}

// AllowN checks if n requests are allowed under the current rate limit
func (rl *RateLimiter) AllowN(n float64) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	elapsed := now.Sub(rl.lastTime).Seconds()

	// Add tokens based on elapsed time
	rl.tokens += elapsed * rl.rate
	if rl.tokens > rl.capacity {
		rl.tokens = rl.capacity
	}

	rl.lastTime = now

	// Check if we have enough tokens
	if rl.tokens >= n {
		rl.tokens -= n
		return true
	}

	return false
}

// Wait blocks until n tokens are available
func (rl *RateLimiter) Wait(n float64) time.Duration {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	elapsed := now.Sub(rl.lastTime).Seconds()

	// Add tokens based on elapsed time
	rl.tokens += elapsed * rl.rate
	if rl.tokens > rl.capacity {
		rl.tokens = rl.capacity
	}

	rl.lastTime = now

	// Check if we have enough tokens
	if rl.tokens >= n {
		rl.tokens -= n
		return 0
	}

	// Calculate wait time
	needed := n - rl.tokens
	waitTime := time.Duration(needed/rl.rate) * time.Second
	return waitTime
}

// Tokens returns the current number of available tokens
func (rl *RateLimiter) Tokens() float64 {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	elapsed := now.Sub(rl.lastTime).Seconds()

	// Add tokens based on elapsed time
	rl.tokens += elapsed * rl.rate
	if rl.tokens > rl.capacity {
		rl.tokens = rl.capacity
	}

	rl.lastTime = now
	return rl.tokens
}

// BackoffStrategy defines different backoff strategies for retries
type BackoffStrategy interface {
	NextBackoff(attempt int) time.Duration
	MaxAttempts() int
}

// ExponentialBackoff implements exponential backoff with jitter
type ExponentialBackoff struct {
	BaseDelay    time.Duration
	MaxDelay     time.Duration
	Multiplier   float64
	Jitter       float64
	MaxAttempts_ int
}

// NewExponentialBackoff creates a new exponential backoff strategy
func NewExponentialBackoff(baseDelay, maxDelay time.Duration, maxAttempts int) *ExponentialBackoff {
	return &ExponentialBackoff{
		BaseDelay:    baseDelay,
		MaxDelay:     maxDelay,
		Multiplier:   2.0,
		Jitter:       0.1,
		MaxAttempts_: maxAttempts,
	}
}

// NextBackoff calculates the next backoff duration
func (eb *ExponentialBackoff) NextBackoff(attempt int) time.Duration {
	if attempt <= 0 {
		return eb.BaseDelay
	}

	// Calculate exponential delay
	delay := eb.BaseDelay
	for i := 0; i < attempt; i++ {
		delay = time.Duration(float64(delay) * eb.Multiplier)
		if delay > eb.MaxDelay {
			delay = eb.MaxDelay
			break
		}
	}

	// Add jitter to prevent thundering herd
	if eb.Jitter > 0 {
		jitterAmount := float64(delay) * eb.Jitter
		jitter := time.Duration(jitterAmount * (2*time.Now().Sub(time.Unix(0, 0)).Seconds() - 1))
		delay += jitter
	}

	if delay > eb.MaxDelay {
		delay = eb.MaxDelay
	}

	return delay
}

// MaxAttempts returns the maximum number of retry attempts
func (eb *ExponentialBackoff) MaxAttempts() int {
	return eb.MaxAttempts_
}

// LinearBackoff implements linear backoff
type LinearBackoff struct {
	BaseDelay    time.Duration
	Increment    time.Duration
	MaxDelay     time.Duration
	MaxAttempts_ int
}

// NewLinearBackoff creates a new linear backoff strategy
func NewLinearBackoff(baseDelay, increment, maxDelay time.Duration, maxAttempts int) *LinearBackoff {
	return &LinearBackoff{
		BaseDelay:    baseDelay,
		Increment:    increment,
		MaxDelay:     maxDelay,
		MaxAttempts_: maxAttempts,
	}
}

// NextBackoff calculates the next backoff duration
func (lb *LinearBackoff) NextBackoff(attempt int) time.Duration {
	delay := lb.BaseDelay + time.Duration(attempt)*lb.Increment
	if delay > lb.MaxDelay {
		delay = lb.MaxDelay
	}
	return delay
}

// MaxAttempts returns the maximum number of retry attempts
func (lb *LinearBackoff) MaxAttempts() int {
	return lb.MaxAttempts_
}

// AdaptiveRateLimiter adjusts rate limits based on APNs feedback
type AdaptiveRateLimiter struct {
	*RateLimiter
	mu               sync.RWMutex
	baseRate         float64
	currentRate      float64
	errorThreshold   float64
	successThreshold float64
	adjustmentFactor float64
	minRate          float64
	maxRate          float64
	
	// Metrics tracking
	successCount int64
	errorCount   int64
	windowStart  time.Time
	windowSize   time.Duration
}

// NewAdaptiveRateLimiter creates a new adaptive rate limiter
func NewAdaptiveRateLimiter(baseRate, capacity float64) *AdaptiveRateLimiter {
	rl := NewRateLimiter(baseRate, capacity)
	
	return &AdaptiveRateLimiter{
		RateLimiter:      rl,
		baseRate:         baseRate,
		currentRate:      baseRate,
		errorThreshold:   0.1,  // 10% error rate triggers slowdown
		successThreshold: 0.95, // 95% success rate allows speedup
		adjustmentFactor: 0.5,  // 50% adjustment factor
		minRate:          baseRate * 0.1,
		maxRate:          baseRate * 2.0,
		windowStart:      time.Now(),
		windowSize:       5 * time.Minute,
	}
}

// RecordSuccess records a successful request
func (arl *AdaptiveRateLimiter) RecordSuccess() {
	arl.mu.Lock()
	defer arl.mu.Unlock()
	
	arl.successCount++
	arl.adjustRateIfNeeded()
}

// RecordError records a failed request
func (arl *AdaptiveRateLimiter) RecordError() {
	arl.mu.Lock()
	defer arl.mu.Unlock()
	
	arl.errorCount++
	arl.adjustRateIfNeeded()
}

// adjustRateIfNeeded adjusts the rate limit based on recent metrics
func (arl *AdaptiveRateLimiter) adjustRateIfNeeded() {
	now := time.Now()
	
	// Check if we should reset the window
	if now.Sub(arl.windowStart) >= arl.windowSize {
		totalRequests := arl.successCount + arl.errorCount
		
		if totalRequests > 0 {
			errorRate := float64(arl.errorCount) / float64(totalRequests)
			
			if errorRate > arl.errorThreshold {
				// Too many errors, slow down
				newRate := arl.currentRate * (1 - arl.adjustmentFactor)
				if newRate < arl.minRate {
					newRate = arl.minRate
				}
				arl.currentRate = newRate
				arl.RateLimiter.rate = newRate
			} else if errorRate < (1 - arl.successThreshold) {
				// Very few errors, speed up
				newRate := arl.currentRate * (1 + arl.adjustmentFactor)
				if newRate > arl.maxRate {
					newRate = arl.maxRate
				}
				arl.currentRate = newRate
				arl.RateLimiter.rate = newRate
			}
		}
		
		// Reset counters
		arl.successCount = 0
		arl.errorCount = 0
		arl.windowStart = now
	}
}

// GetStats returns rate limiter statistics
func (arl *AdaptiveRateLimiter) GetStats() AdaptiveRateLimiterStats {
	arl.mu.RLock()
	defer arl.mu.RUnlock()
	
	totalRequests := arl.successCount + arl.errorCount
	var errorRate float64
	if totalRequests > 0 {
		errorRate = float64(arl.errorCount) / float64(totalRequests)
	}
	
	return AdaptiveRateLimiterStats{
		BaseRate:       arl.baseRate,
		CurrentRate:    arl.currentRate,
		AvailableTokens: arl.RateLimiter.Tokens(),
		SuccessCount:   arl.successCount,
		ErrorCount:     arl.errorCount,
		ErrorRate:      errorRate,
		WindowStart:    arl.windowStart,
	}
}

// AdaptiveRateLimiterStats holds statistics for the adaptive rate limiter
type AdaptiveRateLimiterStats struct {
	BaseRate        float64   `json:"base_rate"`
	CurrentRate     float64   `json:"current_rate"`
	AvailableTokens float64   `json:"available_tokens"`
	SuccessCount    int64     `json:"success_count"`
	ErrorCount      int64     `json:"error_count"`
	ErrorRate       float64   `json:"error_rate"`
	WindowStart     time.Time `json:"window_start"`
}