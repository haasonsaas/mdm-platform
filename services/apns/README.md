# MDM APNs Infrastructure

A robust, production-ready Apple Push Notification service (APNs) infrastructure designed specifically for Mobile Device Management (MDM) systems. This implementation provides enterprise-grade reliability, performance, and monitoring capabilities.

## Features

### Core APNs Integration
- **Persistent HTTP/2 Connections**: Efficient connection pooling and management
- **MDM-Specific Payload Formatting**: Optimized for MDM command delivery
- **Environment Support**: Both development and production APNs environments
- **Certificate-Based Authentication**: Secure authentication using MDM push certificates

### Advanced Queue Management
- **Priority Queuing**: Multi-level priority system for urgent vs routine notifications
- **Intelligent Scheduling**: Support for scheduled delivery and delayed notifications
- **Batch Processing**: Efficient handling of multiple notifications
- **Persistence Layer**: Queue state persistence across service restarts

### Robust Error Handling
- **Smart Retry Logic**: Exponential backoff with jitter and category-specific strategies
- **Circuit Breaker Pattern**: Automatic failure isolation and recovery
- **Adaptive Rate Limiting**: Dynamic rate adjustment based on APNs feedback
- **Comprehensive Error Categorization**: Network, server, client, and authentication errors

### Certificate Lifecycle Management
- **Automatic Renewal Monitoring**: Proactive certificate expiration tracking
- **Secure Storage**: Encrypted certificate storage with backup rotation
- **Hot Reloading**: Certificate updates without service interruption
- **Backup Management**: Automatic backup creation and cleanup

### Feedback Processing
- **Invalid Token Detection**: Automatic identification and handling of invalid device tokens
- **APNs Response Analysis**: Intelligent processing of APNs error responses
- **Token Blacklisting**: Automatic blacklisting of problematic tokens
- **Cleanup Automation**: Automatic removal of expired and invalid tokens

### Monitoring & Observability
- **Comprehensive Metrics**: Queue size, processing rates, error rates, and more
- **Structured Logging**: JSON-structured logs with contextual information
- **Health Checks**: Service and component health monitoring
- **Performance Tracking**: Request timing and throughput metrics

## Architecture

```
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Client API    │───▶│   Queue System   │───▶│   APNs Client   │
└─────────────────┘    └──────────────────┘    └─────────────────┘
                                │                        │
                                ▼                        ▼
                       ┌──────────────────┐    ┌─────────────────┐
                       │ Retry Handler    │    │ Feedback Service│
                       └──────────────────┘    └─────────────────┘
                                │                        │
                                ▼                        ▼
                       ┌──────────────────┐    ┌─────────────────┐
                       │Circuit Breaker   │    │ Token Manager   │
                       └──────────────────┘    └─────────────────┘
                                │
                                ▼
                       ┌──────────────────┐
                       │ Certificate Mgr  │
                       └──────────────────┘
```

## Quick Start

### Installation

```bash
go get -u mdm-apns
```

### Basic Usage

```go
package main

import (
    "context"
    "mdm-apns/apns"
    "mdm-apns/service"
)

func main() {
    // Configure the service
    config := service.Config{
        Environment:      apns.Production,
        Topic:            "com.yourcompany.mdm",
        CertificatePath:  "/path/to/mdm_cert.pem",
        PrivateKeyPath:   "/path/to/mdm_key.pem",
        MaxQueueSize:     10000,
        Concurrency:      5,
        RateLimit:        100.0,
        AutoRenewal:      true,
        Logger:           yourLogger,
        Metrics:          yourMetrics,
    }

    // Create and start the service
    apnsService, err := service.NewAPNsService(config)
    if err != nil {
        log.Fatal(err)
    }

    ctx := context.Background()
    if err := apnsService.Start(ctx); err != nil {
        log.Fatal(err)
    }
    defer apnsService.Stop()

    // Send a notification
    request := service.NotificationRequest{
        DeviceToken: "your-device-token",
        DeviceID:    "device-123",
        Payload:     map[string]interface{}{}, // MDM notifications typically empty
        Priority:    10,
    }

    response, err := apnsService.SendNotification(ctx, request)
    if err != nil {
        log.Printf("Error: %v", err)
    } else {
        log.Printf("Queued: %+v", response)
    }
}
```

## Configuration

### Service Configuration

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `Environment` | `apns.APNsEnvironment` | Required | APNs environment (Development/Production) |
| `Topic` | `string` | Required | APNs topic (MDM bundle ID) |
| `CertificatePath` | `string` | Required | Path to MDM push certificate |
| `PrivateKeyPath` | `string` | Required | Path to private key |
| `MaxQueueSize` | `int` | 10000 | Maximum queue size |
| `Concurrency` | `int` | 5 | Number of concurrent workers |
| `RateLimit` | `float64` | 100.0 | Requests per second |
| `BurstLimit` | `float64` | 200.0 | Burst capacity |
| `MaxRetryAttempts` | `int` | 3 | Maximum retry attempts |
| `BaseRetryDelay` | `time.Duration` | 1s | Base retry delay |
| `MaxRetryDelay` | `time.Duration` | 30s | Maximum retry delay |
| `AutoRenewal` | `bool` | false | Enable automatic certificate renewal |
| `RenewalThreshold` | `time.Duration` | 30 days | Certificate renewal threshold |

### Environment Variables

```bash
# APNs Configuration
APNS_ENVIRONMENT=production
APNS_TOPIC=com.yourcompany.mdm
APNS_CERT_PATH=/etc/ssl/mdm_cert.pem
APNS_KEY_PATH=/etc/ssl/mdm_key.pem

# Queue Configuration
APNS_MAX_QUEUE_SIZE=10000
APNS_CONCURRENCY=5
APNS_RATE_LIMIT=100

# Certificate Management
APNS_AUTO_RENEWAL=true
APNS_RENEWAL_THRESHOLD=720h
```

## Advanced Features

### Priority Queuing

```go
// High priority notification (processed first)
request := service.NotificationRequest{
    DeviceToken: token,
    Priority:    10, // High priority
    Payload:     payload,
}

// Scheduled notification
scheduledTime := time.Now().Add(1 * time.Hour)
request := service.NotificationRequest{
    DeviceToken:   token,
    ScheduledTime: &scheduledTime,
    Payload:       payload,
}
```

### Batch Operations

```go
requests := []service.NotificationRequest{
    {DeviceToken: "token1", Payload: payload1},
    {DeviceToken: "token2", Payload: payload2},
    {DeviceToken: "token3", Payload: payload3},
}

responses, err := apnsService.SendBatchNotifications(ctx, requests)
```

### Custom Error Handling

```go
// Implement custom feedback handler
type CustomFeedbackHandler struct{}

func (h *CustomFeedbackHandler) ProcessAPNsResponse(response *apns.Response, deviceToken string) error {
    // Custom logic for handling APNs responses
    return nil
}

func (h *CustomFeedbackHandler) ProcessManualInvalidation(deviceToken string, reason string) error {
    // Custom logic for manual token invalidation
    return nil
}
```

### Monitoring Integration

```go
// Implement custom metrics collector
type PrometheusMetrics struct {
    // Prometheus metrics here
}

func (m *PrometheusMetrics) IncrementCounter(name string, tags map[string]string) {
    // Increment Prometheus counter
}

func (m *PrometheusMetrics) RecordGauge(name string, value float64, tags map[string]string) {
    // Record Prometheus gauge
}

func (m *PrometheusMetrics) RecordTiming(name string, duration time.Duration, tags map[string]string) {
    // Record Prometheus histogram
}
```

## Performance Tuning

### Connection Pooling

- **MaxConnections**: Set to 2x concurrency for optimal performance
- **HTTP/2 Multiplexing**: Automatic request multiplexing over persistent connections
- **Connection Health**: Automatic connection health monitoring and recovery

### Rate Limiting

- **Adaptive Rate Limiting**: Automatically adjusts based on APNs feedback
- **Category-Specific Limits**: Different limits for different error categories
- **Burst Handling**: Configurable burst capacity for traffic spikes

### Memory Management

- **Queue Size Limits**: Configurable maximum queue size
- **Connection Pooling**: Bounded connection pools
- **Automatic Cleanup**: Regular cleanup of expired tokens and old retry states

## Troubleshooting

### Common Issues

1. **Certificate Errors**
   - Verify certificate and private key match
   - Check certificate expiration
   - Ensure proper file permissions (600 for private key)

2. **Connection Issues**
   - Verify network connectivity to APNs
   - Check firewall rules for outbound HTTPS
   - Validate HTTP/2 support

3. **Rate Limiting**
   - Monitor rate limit metrics
   - Adjust rate limits based on APNs feedback
   - Implement exponential backoff

### Debug Logging

```go
config.Logger = &DebugLogger{Level: DEBUG}
```

### Health Checks

```go
// Check service health
stats := apnsService.GetServiceStats()
if !stats.Running {
    // Service is not running
}

if stats.CertificateInfo.NeedsRenewal {
    // Certificate needs renewal
}
```

## Security Considerations

### Certificate Security
- Store certificates in secure locations with restricted permissions
- Use encrypted storage for certificate persistence
- Implement certificate rotation procedures
- Monitor certificate expiration

### Network Security
- Use TLS 1.2+ for all connections
- Implement proper firewall rules
- Monitor for unusual traffic patterns
- Log all security-relevant events

### Token Management
- Regularly clean up invalid tokens
- Implement token validation procedures
- Monitor for suspicious token patterns
- Secure token storage and transmission

## License

MIT License - see LICENSE file for details.

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests
5. Submit a pull request

## Support

For issues and questions:
- Create an issue on GitHub
- Check the troubleshooting guide
- Review the examples directory