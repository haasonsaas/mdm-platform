package apns

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"

	"golang.org/x/net/http2"
)

// APNSEnvironment represents the APNs environment
type APNSEnvironment string

const (
	Development APNSEnvironment = "https://api.development.push.apple.com"
	Production  APNSEnvironment = "https://api.push.apple.com"
)

// Client represents an APNs client with persistent HTTP/2 connection
type Client struct {
	httpClient  *http.Client
	environment APNSEnvironment
	certificate tls.Certificate
	mu          sync.RWMutex
	closed      bool
	
	// Connection management
	connectionPool chan *http.Client
	maxConnections int
	
	// Monitoring and logging
	logger Logger
	metrics Metrics
}

// Logger interface for structured logging
type Logger interface {
	Info(msg string, fields ...interface{})
	Error(msg string, fields ...interface{})
	Debug(msg string, fields ...interface{})
	Warn(msg string, fields ...interface{})
}

// Metrics interface for monitoring
type Metrics interface {
	IncrementCounter(name string, tags map[string]string)
	RecordGauge(name string, value float64, tags map[string]string)
	RecordTiming(name string, duration time.Duration, tags map[string]string)
}

// ClientConfig holds configuration for APNs client
type ClientConfig struct {
	Environment    APNSEnvironment
	Certificate    tls.Certificate
	MaxConnections int
	Timeout        time.Duration
	Logger         Logger
	Metrics        Metrics
}

// NewClient creates a new APNs client with persistent HTTP/2 connections
func NewClient(config ClientConfig) (*Client, error) {
	if config.MaxConnections == 0 {
		config.MaxConnections = 10
	}
	if config.Timeout == 0 {
		config.Timeout = 30 * time.Second
	}

	// Configure TLS for HTTP/2
	tlsConfig := &tls.Config{
		Certificates: []tls.Certificate{config.Certificate},
		NextProtos:   []string{"h2"},
		MinVersion:   tls.VersionTLS12,
	}

	// Create HTTP/2 transport
	transport := &http2.Transport{
		TLSClientConfig: tlsConfig,
		// Connection management settings
		MaxHeaderTableSize:     4096,
		MaxFrameSize:          16384,
		MaxConcurrentStreams:  1000,
		MaxDecoderHeaderTableSize: 4096,
		MaxEncoderHeaderTableSize: 4096,
		
		// Idle connection settings
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		
		// Keep-alive settings
		ReadIdleTimeout:  30 * time.Second,
		PingTimeout:      15 * time.Second,
	}

	httpClient := &http.Client{
		Transport: transport,
		Timeout:   config.Timeout,
	}

	client := &Client{
		httpClient:     httpClient,
		environment:    config.Environment,
		certificate:    config.Certificate,
		maxConnections: config.MaxConnections,
		connectionPool: make(chan *http.Client, config.MaxConnections),
		logger:         config.Logger,
		metrics:        config.Metrics,
	}

	// Pre-warm connection pool
	for i := 0; i < config.MaxConnections; i++ {
		client.connectionPool <- httpClient
	}

	return client, nil
}

// GetConnection retrieves a connection from the pool
func (c *Client) GetConnection() *http.Client {
	select {
	case client := <-c.connectionPool:
		return client
	default:
		// If pool is empty, create a new client (will share underlying connections)
		return c.httpClient
	}
}

// ReturnConnection returns a connection to the pool
func (c *Client) ReturnConnection(client *http.Client) {
	select {
	case c.connectionPool <- client:
		// Successfully returned to pool
	default:
		// Pool is full, discard this client reference
	}
}

// IsHealthy checks if the client connection is healthy
func (c *Client) IsHealthy(ctx context.Context) error {
	c.mu.RLock()
	if c.closed {
		c.mu.RUnlock()
		return fmt.Errorf("client is closed")
	}
	c.mu.RUnlock()

	// Create a test request to check connectivity
	req, err := http.NewRequestWithContext(ctx, "GET", string(c.environment), nil)
	if err != nil {
		return fmt.Errorf("failed to create health check request: %w", err)
	}

	client := c.GetConnection()
	defer c.ReturnConnection(client)

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("health check failed: %w", err)
	}
	resp.Body.Close()

	return nil
}

// Close closes the client and cleans up resources
func (c *Client) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.closed {
		return nil
	}

	c.closed = true
	close(c.connectionPool)

	// Close the underlying transport if it supports it
	if transport, ok := c.httpClient.Transport.(*http2.Transport); ok {
		transport.CloseIdleConnections()
	}

	return nil
}

// ConnectionStats returns statistics about the connection pool
func (c *Client) ConnectionStats() ConnectionStats {
	return ConnectionStats{
		PoolSize:      len(c.connectionPool),
		MaxPoolSize:   c.maxConnections,
		ActiveConns:   c.maxConnections - len(c.connectionPool),
	}
}

// ConnectionStats holds connection pool statistics
type ConnectionStats struct {
	PoolSize    int `json:"pool_size"`
	MaxPoolSize int `json:"max_pool_size"`
	ActiveConns int `json:"active_connections"`
}