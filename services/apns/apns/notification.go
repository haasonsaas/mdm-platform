package apns

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// Notification represents an APNs notification
type Notification struct {
	DeviceToken string                 `json:"device_token"`
	Topic       string                 `json:"topic"`
	Payload     map[string]interface{} `json:"payload"`
	Headers     map[string]string      `json:"headers,omitempty"`
	Priority    int                    `json:"priority,omitempty"`
	Expiration  *time.Time             `json:"expiration,omitempty"`
	CollapseID  string                 `json:"collapse_id,omitempty"`
	PushType    string                 `json:"push_type,omitempty"`
}

// MDMNotification creates a notification specifically for MDM commands
func MDMNotification(deviceToken, topic string) *Notification {
	return &Notification{
		DeviceToken: deviceToken,
		Topic:       topic,
		Payload:     map[string]interface{}{}, // MDM notifications typically have empty payload
		Priority:    10, // High priority for MDM commands
		PushType:    "mdm",
	}
}

// Response represents an APNs response
type Response struct {
	StatusCode   int               `json:"status_code"`
	ApnsID       string            `json:"apns_id"`
	Timestamp    time.Time         `json:"timestamp"`
	Reason       string            `json:"reason,omitempty"`
	ErrorDetails map[string]string `json:"error_details,omitempty"`
}

// IsSuccess returns true if the notification was successfully sent
func (r *Response) IsSuccess() bool {
	return r.StatusCode == 200
}

// IsRetryable returns true if the error is retryable
func (r *Response) IsRetryable() bool {
	switch r.StatusCode {
	case 429, 500, 502, 503, 504:
		return true
	default:
		return false
	}
}

// Send sends a notification to APNs
func (c *Client) Send(ctx context.Context, notification *Notification) (*Response, error) {
	startTime := time.Now()
	
	c.mu.RLock()
	if c.closed {
		c.mu.RUnlock()
		return nil, fmt.Errorf("client is closed")
	}
	c.mu.RUnlock()

	// Validate notification
	if err := c.validateNotification(notification); err != nil {
		return nil, fmt.Errorf("invalid notification: %w", err)
	}

	// Build request
	req, err := c.buildRequest(ctx, notification)
	if err != nil {
		return nil, fmt.Errorf("failed to build request: %w", err)
	}

	// Get connection from pool
	httpClient := c.GetConnection()
	defer c.ReturnConnection(httpClient)

	// Send request
	resp, err := httpClient.Do(req)
	if err != nil {
		if c.metrics != nil {
			c.metrics.IncrementCounter("apns.send.error", map[string]string{
				"error_type": "request_failed",
			})
		}
		return nil, fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()

	// Record metrics
	duration := time.Since(startTime)
	if c.metrics != nil {
		c.metrics.RecordTiming("apns.send.duration", duration, map[string]string{
			"status_code": strconv.Itoa(resp.StatusCode),
		})
		c.metrics.IncrementCounter("apns.send.total", map[string]string{
			"status_code": strconv.Itoa(resp.StatusCode),
		})
	}

	// Parse response
	response := &Response{
		StatusCode: resp.StatusCode,
		ApnsID:     resp.Header.Get("apns-id"),
		Timestamp:  time.Now(),
	}

	// Handle error responses
	if resp.StatusCode != 200 {
		var errorBody map[string]interface{}
		if err := json.NewDecoder(resp.Body).Decode(&errorBody); err == nil {
			if reason, ok := errorBody["reason"].(string); ok {
				response.Reason = reason
			}
			response.ErrorDetails = make(map[string]string)
			for k, v := range errorBody {
				if str, ok := v.(string); ok {
					response.ErrorDetails[k] = str
				}
			}
		}

		if c.logger != nil {
			c.logger.Error("APNs request failed",
				"status_code", resp.StatusCode,
				"apns_id", response.ApnsID,
				"reason", response.Reason,
				"device_token", notification.DeviceToken[:8]+"...",
			)
		}
	}

	return response, nil
}

// validateNotification validates a notification before sending
func (c *Client) validateNotification(notification *Notification) error {
	if notification.DeviceToken == "" {
		return fmt.Errorf("device token is required")
	}
	
	if len(notification.DeviceToken) != 64 {
		return fmt.Errorf("device token must be 64 characters long")
	}

	if notification.Topic == "" {
		return fmt.Errorf("topic is required")
	}

	if notification.Priority != 0 && notification.Priority != 5 && notification.Priority != 10 {
		return fmt.Errorf("priority must be 5 or 10")
	}

	// Validate payload size (4KB limit)
	payloadBytes, err := json.Marshal(notification.Payload)
	if err != nil {
		return fmt.Errorf("invalid payload: %w", err)
	}
	
	if len(payloadBytes) > 4096 {
		return fmt.Errorf("payload too large: %d bytes (max 4096)", len(payloadBytes))
	}

	return nil
}

// buildRequest builds an HTTP request for the notification
func (c *Client) buildRequest(ctx context.Context, notification *Notification) (*http.Request, error) {
	// Prepare payload
	payloadBytes, err := json.Marshal(notification.Payload)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal payload: %w", err)
	}

	// Build URL
	url := fmt.Sprintf("%s/3/device/%s", c.environment, notification.DeviceToken)

	// Create request
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(payloadBytes))
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	// Set required headers
	req.Header.Set("Content-Type", "application/json")
	
	if notification.Topic != "" {
		req.Header.Set("apns-topic", notification.Topic)
	}

	if notification.Priority > 0 {
		req.Header.Set("apns-priority", strconv.Itoa(notification.Priority))
	}

	if notification.Expiration != nil {
		req.Header.Set("apns-expiration", strconv.FormatInt(notification.Expiration.Unix(), 10))
	}

	if notification.CollapseID != "" {
		req.Header.Set("apns-collapse-id", notification.CollapseID)
	}

	if notification.PushType != "" {
		req.Header.Set("apns-push-type", notification.PushType)
	}

	// Set custom headers
	for key, value := range notification.Headers {
		req.Header.Set(key, value)
	}

	return req, nil
}

// SendBatch sends multiple notifications concurrently
func (c *Client) SendBatch(ctx context.Context, notifications []*Notification, concurrency int) ([]*Response, error) {
	if concurrency <= 0 {
		concurrency = 10
	}

	responses := make([]*Response, len(notifications))
	semaphore := make(chan struct{}, concurrency)
	
	var wg sync.WaitGroup
	for i, notification := range notifications {
		wg.Add(1)
		go func(index int, notif *Notification) {
			defer wg.Done()
			
			semaphore <- struct{}{} // Acquire
			defer func() { <-semaphore }() // Release
			
			resp, err := c.Send(ctx, notif)
			if err != nil {
				// Create error response
				resp = &Response{
					StatusCode: 0,
					Timestamp:  time.Now(),
					Reason:     err.Error(),
				}
			}
			responses[index] = resp
		}(i, notification)
	}
	
	wg.Wait()
	return responses, nil
}