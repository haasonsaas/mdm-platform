# Device Command Queue

A robust, scalable command queuing system for device management that provides reliable message queuing, command dispatch via APNs integration, response handling, retry logic, and real-time status updates.

## Architecture Overview

### Core Components

1. **Command Queue Engine**: Reliable message queuing using Redis/PostgreSQL with command serialization/deserialization
2. **APNs Integration**: Command dispatch through Apple Push Notification service
3. **Response Handling**: Device response parsing, validation, and processing
4. **Retry Logic**: Configurable retry mechanisms with exponential backoff
5. **Status Tracking**: Real-time command status updates and comprehensive history
6. **Queue Management**: Multiple queue support with filtering and priority handling

### Key Features

- **High Throughput**: Designed to handle thousands of concurrent commands
- **Reliability**: Guarantees around command delivery with retry mechanisms
- **Real-time Updates**: WebSocket-based live status updates
- **Flexible Queuing**: Support for immediate and scheduled commands
- **Comprehensive Monitoring**: Built-in metrics, alerts, and performance tracking
- **Multi-platform**: iOS, Android, Windows, and macOS device support

## Quick Start

### Prerequisites

- Python 3.11+
- PostgreSQL 15+
- Redis 7+
- Docker & Docker Compose (optional)

### Installation

1. **Clone the repository**:
```bash
git clone <repository-url>
cd device-command-queue
```

2. **Install dependencies**:
```bash
pip install -r requirements.txt
```

3. **Set up environment variables**:
```bash
cp .env.example .env
# Edit .env with your configuration
```

4. **Start services with Docker Compose**:
```bash
docker-compose up -d
```

5. **Run database migrations**:
```bash
alembic upgrade head
```

6. **Start the API server**:
```bash
uvicorn app.main:app --reload
```

The API will be available at `http://localhost:8000` with documentation at `http://localhost:8000/docs`.

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://postgres:postgres@localhost:5432/device_commands` |
| `REDIS_URL` | Redis connection string | `redis://localhost:6379` |
| `APNS_KEY_ID` | APNs authentication key ID | None |
| `APNS_TEAM_ID` | Apple Developer Team ID | None |
| `APNS_BUNDLE_ID` | App bundle identifier | None |
| `APNS_PRIVATE_KEY_PATH` | Path to APNs private key file | None |
| `APNS_USE_SANDBOX` | Use APNs sandbox environment | `True` |

### APNs Setup

1. Create an APNs authentication key in Apple Developer Console
2. Download the `.p8` key file
3. Set the environment variables:
   - `APNS_KEY_ID`: Your key ID
   - `APNS_TEAM_ID`: Your team ID
   - `APNS_BUNDLE_ID`: Your app's bundle ID
   - `APNS_PRIVATE_KEY_PATH`: Path to the `.p8` file

## API Documentation

### Core Endpoints

#### Devices
- `POST /api/v1/devices/register` - Register a new device
- `GET /api/v1/devices/` - List devices with filtering
- `GET /api/v1/devices/{device_id}` - Get device details
- `POST /api/v1/devices/{device_id}/checkin` - Device check-in
- `POST /api/v1/devices/{device_id}/unenroll` - Unenroll device

#### Commands
- `POST /api/v1/commands/` - Create a command
- `POST /api/v1/commands/bulk` - Create commands for multiple devices
- `GET /api/v1/commands/` - List commands with filtering
- `POST /api/v1/commands/{command_id}/send` - Send command immediately
- `POST /api/v1/commands/{command_id}/response` - Submit device response

#### Queues
- `POST /api/v1/queues/` - Create a command queue
- `GET /api/v1/queues/` - List queues
- `POST /api/v1/queues/{queue_id}/devices` - Add device to queue
- `POST /api/v1/queues/{queue_id}/process` - Trigger queue processing

#### Monitoring
- `GET /api/v1/monitoring/metrics/latest` - Get latest system metrics
- `GET /api/v1/monitoring/health` - System health status
- `WS /api/v1/monitoring/ws/{client_id}` - Real-time updates WebSocket

### Command Flow

1. **Command Creation**: Commands are created via API with target device and parameters
2. **Queue Assignment**: Commands are automatically queued based on device membership
3. **Processing**: Background workers process queues and send commands via APNs
4. **Device Response**: Devices respond with status updates (ack, progress, result, error)
5. **Completion**: Commands are marked as completed or failed with detailed tracking

## Command Processing Architecture

### Queue System

The system supports multiple command queues with different configurations:

```python
# Example queue configuration
{
    "name": "high_priority_ios",
    "max_concurrent_commands": 50,
    "batch_size": 100,
    "device_filters": {
        "platforms": ["ios"],
        "enrolled_only": true
    },
    "command_filters": {
        "priorities": ["high", "urgent"]
    }
}
```

### Command Types

Supported command types include:

- **Device Management**: `device_information`, `device_lock`, `device_wipe`
- **App Management**: `install_app`, `remove_app`, `update_app`
- **Profile Management**: `install_profile`, `remove_profile`
- **Security**: `security_info`, `restrictions`, `set_password`

### Retry Logic

Commands support configurable retry logic:

- **Max Retries**: Configurable maximum retry attempts (default: 3)
- **Retry Delay**: Exponential backoff with configurable base delay
- **Timeout Handling**: Commands timeout after configurable period
- **Failure Reasons**: Detailed error tracking and categorization

## Real-time Updates

The system provides real-time updates via WebSocket connections:

```javascript
// Connect to WebSocket
const ws = new WebSocket('ws://localhost:8000/api/v1/monitoring/ws/client123');

// Subscribe to specific channels
ws.send(JSON.stringify({
    action: 'subscribe',
    channels: ['command_updates', 'device_updates', 'alerts']
}));

// Handle updates
ws.onmessage = (event) => {
    const update = JSON.parse(event.data);
    console.log('Received update:', update);
};
```

### Available Channels

- `command_updates`: Command status changes
- `device_updates`: Device enrollment/check-in events
- `alerts`: System alerts and notifications
- `queue_status`: Queue processing status updates

## Monitoring and Metrics

### Built-in Metrics

The system collects comprehensive metrics:

- **Device Metrics**: Total devices, enrollment rate, online status
- **Command Metrics**: Success rates, processing times, failure reasons
- **Queue Metrics**: Processing rates, backlog sizes, performance
- **System Metrics**: Memory usage, response times, error rates

### Health Checks

Automated health checks monitor:

- Database connectivity
- Redis connectivity
- APNs service status
- Queue processing activity
- Command success rates

### Alerting

Configurable alerts for:

- Low device enrollment rates
- High command failure rates
- System health issues
- Queue processing problems

## Development

### Running Tests

```bash
# Run all tests
pytest

# Run with coverage
pytest --cov=app tests/

# Run specific test categories
pytest tests/unit/
pytest tests/integration/
```

### Database Migrations

```bash
# Create new migration
alembic revision --autogenerate -m "Description"

# Apply migrations
alembic upgrade head

# Rollback migration
alembic downgrade -1
```

### Code Quality

```bash
# Format code
black app/ tests/

# Sort imports
isort app/ tests/

# Type checking
mypy app/
```

## Production Deployment

### Docker Deployment

```bash
# Build and start all services
docker-compose -f docker-compose.prod.yml up -d

# Scale workers
docker-compose -f docker-compose.prod.yml up -d --scale celery_worker=4
```

### Environment Configuration

For production, ensure:

1. **Security**: Use strong passwords and API keys
2. **SSL/TLS**: Enable HTTPS for all endpoints
3. **Database**: Use managed PostgreSQL service
4. **Caching**: Use managed Redis service
5. **Monitoring**: Set up log aggregation and metrics collection
6. **Scaling**: Configure horizontal scaling for workers

### Performance Tuning

Key settings for high throughput:

```yaml
# Worker configuration
celery_worker:
  concurrency: 4
  max_tasks_per_child: 1000
  
# Queue configuration
queues:
  - name: "high_priority"
    max_concurrent_commands: 100
    batch_size: 200
    processing_interval_seconds: 10
```

## Security Considerations

### Authentication

- API key authentication for external integrations
- Device certificate-based authentication for MDM
- JWT tokens for admin interfaces

### Data Protection

- Encryption at rest for sensitive device data
- TLS encryption for all API communications
- Secure APNs certificate handling

### Access Control

- Role-based access control (RBAC)
- Device-level access restrictions
- Audit logging for all operations

## Troubleshooting

### Common Issues

1. **APNs Connection Failures**
   - Verify certificate and key files
   - Check network connectivity
   - Validate bundle ID and team ID

2. **Command Delivery Issues**
   - Check device push token validity
   - Verify device enrollment status
   - Review queue configuration

3. **Performance Problems**
   - Monitor Redis memory usage
   - Check database query performance
   - Scale worker processes

### Logging

Structured logging with correlation IDs:

```python
logger.info(
    "Command processed",
    command_id=str(command.id),
    device_id=device.device_id,
    duration_ms=processing_time
)
```

### Debug Mode

Enable debug logging:

```bash
export LOG_LEVEL=DEBUG
uvicorn app.main:app --log-level debug
```

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests for new functionality
5. Ensure all tests pass
6. Submit a pull request

## License

MIT License - see LICENSE file for details.

## Support

For issues and questions:

- GitHub Issues: [repository-url]/issues
- Documentation: [documentation-url]
- API Reference: http://localhost:8000/docs