package main

import (
	"context"
	"crypto/tls"
	"log"
	"time"

	"mdm-apns/apns"
	"mdm-apns/service"
)

// SimpleLogger implements the Logger interface
type SimpleLogger struct{}

func (l *SimpleLogger) Info(msg string, fields ...interface{}) {
	log.Printf("[INFO] %s %v", msg, fields)
}

func (l *SimpleLogger) Error(msg string, fields ...interface{}) {
	log.Printf("[ERROR] %s %v", msg, fields)
}

func (l *SimpleLogger) Debug(msg string, fields ...interface{}) {
	log.Printf("[DEBUG] %s %v", msg, fields)
}

func (l *SimpleLogger) Warn(msg string, fields ...interface{}) {
	log.Printf("[WARN] %s %v", msg, fields)
}

// SimpleMetrics implements the Metrics interface
type SimpleMetrics struct{}

func (m *SimpleMetrics) IncrementCounter(name string, tags map[string]string) {
	log.Printf("[METRIC] Counter %s incremented with tags: %v", name, tags)
}

func (m *SimpleMetrics) RecordGauge(name string, value float64, tags map[string]string) {
	log.Printf("[METRIC] Gauge %s = %.2f with tags: %v", name, value, tags)
}

func (m *SimpleMetrics) RecordTiming(name string, duration time.Duration, tags map[string]string) {
	log.Printf("[METRIC] Timing %s = %v with tags: %v", name, duration, tags)
}

func main() {
	logger := &SimpleLogger{}
	metrics := &SimpleMetrics{}

	// Load certificate (in a real app, you'd load from actual files)
	// For this example, we're using a dummy certificate
	cert := tls.Certificate{
		// In reality, you would load your actual MDM push certificate here
		// Certificate: [][]byte{certBytes},
		// PrivateKey:  privateKey,
	}

	// Configure the APNs service
	config := service.Config{
		Environment:      apns.Development, // Use Development for testing
		Topic:            "com.example.mdm", // Your MDM topic
		CertificatePath:  "/path/to/cert.pem",
		PrivateKeyPath:   "/path/to/key.pem",
		MaxQueueSize:     1000,
		Concurrency:      3,
		RateLimit:        50.0, // 50 requests per second
		BurstLimit:       100.0,
		MaxRetryAttempts: 3,
		BaseRetryDelay:   time.Second,
		MaxRetryDelay:    30 * time.Second,
		AutoRenewal:      true,
		RenewalThreshold: 30 * 24 * time.Hour,
		Logger:           logger,
		Metrics:          metrics,
	}

	// Create the service
	apnsService, err := service.NewAPNsService(config)
	if err != nil {
		log.Fatalf("Failed to create APNs service: %v", err)
	}

	// Start the service
	ctx := context.Background()
	if err := apnsService.Start(ctx); err != nil {
		log.Fatalf("Failed to start APNs service: %v", err)
	}
	defer apnsService.Stop()

	logger.Info("APNs service started successfully")

	// Example: Send a push notification
	request := service.NotificationRequest{
		DeviceToken: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", // Example token
		DeviceID:    "device-123",
		Payload:     map[string]interface{}{}, // MDM notifications typically have empty payload
		Priority:    10, // High priority for MDM
	}

	response, err := apnsService.SendNotification(ctx, request)
	if err != nil {
		log.Printf("Failed to send notification: %v", err)
	} else {
		log.Printf("Notification queued successfully: %+v", response)
	}

	// Example: Send batch notifications
	batchRequests := []service.NotificationRequest{
		{
			DeviceToken: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			DeviceID:    "device-124",
			Payload:     map[string]interface{}{},
			Priority:    10,
		},
		{
			DeviceToken: "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
			DeviceID:    "device-125",
			Payload:     map[string]interface{}{},
			Priority:    10,
		},
	}

	batchResponses, err := apnsService.SendBatchNotifications(ctx, batchRequests)
	if err != nil {
		log.Printf("Failed to send batch notifications: %v", err)
	} else {
		log.Printf("Batch notifications queued: %d responses", len(batchResponses))
		for i, resp := range batchResponses {
			log.Printf("  Response %d: %+v", i, resp)
		}
	}

	// Example: Get service statistics
	stats := apnsService.GetServiceStats()
	log.Printf("Service stats: %+v", stats)

	// Keep the service running for a while to process notifications
	time.Sleep(10 * time.Second)

	logger.Info("Example completed")
}