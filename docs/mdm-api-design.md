# MDM REST API Design Document

## Overview

This document outlines the design and architecture of the MDM (Mobile Device Management) REST API, focusing on developer experience, scalability, and Apple MDM protocol compliance.

## Design Principles

### 1. API-First Design
- Complete OpenAPI 3.0 specification before implementation
- Schema-driven development for consistency
- Auto-generated SDKs and documentation
- Contract testing between services

### 2. Developer Experience
- Intuitive resource-based URLs
- Consistent response formats
- Comprehensive error messages with actionable details
- Rich metadata in responses (pagination, links, etc.)

### 3. RESTful Architecture
- HTTP verbs align with operations (GET, POST, PUT, PATCH, DELETE)
- Stateless design
- Cacheable responses where appropriate
- Uniform interface

### 4. Security First
- JWT-based authentication with refresh tokens
- Scope-based authorization
- Rate limiting with different tiers
- HMAC-signed webhooks

## Core Endpoint Categories

### Authentication & Authorization

**Base Path:** `/api/v1/auth`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/token` | POST | Generate access token |
| `/token/refresh` | POST | Refresh existing token |
| `/token/revoke` | POST | Revoke current token |

**Key Features:**
- JWT tokens with configurable expiration
- Refresh token rotation for security
- Scope-based permissions (devices:read, commands:execute, etc.)
- Support for API keys and OAuth 2.0

### Device Management

**Base Path:** `/api/v1/devices`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/` | GET | List devices with filtering/pagination |
| `/` | POST | Initiate device enrollment |
| `/{deviceId}` | GET | Get device details |
| `/{deviceId}` | PATCH | Update device attributes |
| `/{deviceId}` | DELETE | Unenroll device |

**Advanced Features:**
- Rich filtering: `?status=enrolled&platform=ios&group_id=123`
- Sorting: `?sort=name:asc,last_seen:desc`
- Field selection: `?fields=id,name,status,last_seen`
- Bulk operations support
- Real-time device status via WebSockets

### Command Execution

**Base Path:** `/api/v1/devices/{deviceId}/commands` and `/api/v1/commands`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/devices/{deviceId}/commands` | GET | List device command history |
| `/devices/{deviceId}/commands` | POST | Send command to device |
| `/commands/{commandId}` | GET | Get command status |

**Supported Commands:**
- `device_lock` - Lock device with message
- `device_wipe` - Wipe device data
- `clear_passcode` - Remove device passcode
- `device_info` - Request device information
- `installed_apps` - Get installed applications
- `restart_device` - Restart device
- `shutdown_device` - Shutdown device
- `enable_lost_mode` - Enable lost mode with message
- `disable_lost_mode` - Disable lost mode
- `play_sound` - Play sound on device
- `install_profile` - Install configuration profile
- `remove_profile` - Remove configuration profile
- `install_app` - Install application
- `remove_app` - Remove application

**Command Flow:**
1. Command queued (status: `queued`)
2. Sent to device (status: `pending`)
3. Device acknowledges (status: `acknowledged`)
4. Command completes (status: `completed` or `error`)

### Configuration Profiles

**Base Path:** `/api/v1/profiles`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/` | GET | List profiles |
| `/` | POST | Create profile |
| `/{profileId}` | GET | Get profile details |
| `/{profileId}` | PUT | Update profile |
| `/{profileId}` | DELETE | Delete profile |
| `/{profileId}/assign` | POST | Assign to devices/groups |

**Profile Types Supported:**
- WiFi configuration
- VPN settings
- Email accounts
- Certificate installation
- Restrictions/policies
- App configuration
- Single Sign-On

### Application Management

**Base Path:** `/api/v1/applications`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/` | GET | List applications |
| `/` | POST | Add application |
| `/{appId}` | GET | Get application details |
| `/{appId}` | PUT | Update application |
| `/{appId}` | DELETE | Remove application |
| `/{appId}/assign` | POST | Assign to devices/groups |

**Application Types:**
- **Store Apps:** App Store applications
- **Enterprise Apps:** Internal/custom applications
- **Web Clips:** Web application shortcuts

### Device Groups

**Base Path:** `/api/v1/groups`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/` | GET | List groups |
| `/` | POST | Create group |
| `/{groupId}` | GET | Get group details |
| `/{groupId}` | PUT | Update group |
| `/{groupId}` | DELETE | Delete group |
| `/{groupId}/members` | GET | List group members |
| `/{groupId}/members` | POST | Add devices to group |
| `/{groupId}/members` | DELETE | Remove devices from group |

**Group Types:**
- **Static Groups:** Manually managed membership
- **Dynamic Groups:** Rule-based automatic membership

**Dynamic Group Rules Examples:**
```json
{
  "rules": [
    {
      "field": "os_version",
      "operator": "greater_than",
      "value": "15.0"
    },
    {
      "field": "model",
      "operator": "contains",
      "value": "iPhone"
    }
  ]
}
```

### Webhooks & Real-time Events

**Base Path:** `/api/v1/webhooks`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/` | GET | List webhook subscriptions |
| `/` | POST | Create webhook |
| `/{webhookId}` | GET | Get webhook details |
| `/{webhookId}` | PUT | Update webhook |
| `/{webhookId}` | DELETE | Delete webhook |

**Supported Events:**
- `device.enrolled` - Device completed enrollment
- `device.unenrolled` - Device removed from management
- `device.updated` - Device information changed
- `device.check_in` - Device checked in with MDM
- `command.acknowledged` - Device acknowledged command
- `command.completed` - Command execution completed
- `command.error` - Command execution failed
- `profile.installed` - Profile successfully installed
- `profile.removed` - Profile removed from device
- `app.installed` - Application installed
- `app.removed` - Application removed
- `compliance.violated` - Device became non-compliant
- `compliance.restored` - Device compliance restored

**Webhook Security:**
- HMAC-SHA256 signature verification
- Configurable retry policies
- Exponential backoff
- Dead letter queue for failed deliveries

### Reporting & Analytics

**Base Path:** `/api/v1/reports`

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/device-inventory` | GET | Device inventory report |
| `/compliance` | GET | Compliance status report |
| `/app-usage` | GET | Application usage analytics |
| `/command-history` | GET | Command execution history |

**Report Formats:**
- JSON (default)
- CSV export
- PDF generation
- Excel (XLSX) export

## API Design Patterns

### Pagination

Consistent pagination across all list endpoints:

```json
{
  "data": [...],
  "pagination": {
    "page": 1,
    "page_size": 20,
    "total_pages": 15,
    "total_items": 287,
    "has_next": true,
    "has_previous": false
  }
}
```

### Error Handling

Standardized error format with actionable information:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": {
      "field": "email",
      "reason": "Invalid email format",
      "provided_value": "invalid-email"
    },
    "request_id": "req_123456789",
    "timestamp": "2023-06-20T14:30:00Z"
  }
}
```

### Rate Limiting

Multi-tier rate limiting strategy:

| Tier | Requests/Hour | Burst/Minute | Use Case |
|------|---------------|--------------|----------|
| Basic | 1,000 | 100 | Standard operations |
| Premium | 10,000 | 500 | High-volume integrations |
| Enterprise | 100,000 | 2,000 | Large-scale deployments |

**Headers:**
- `X-RateLimit-Limit`: Request limit per hour
- `X-RateLimit-Remaining`: Remaining requests
- `X-RateLimit-Reset`: Unix timestamp when limit resets

### Filtering & Search

Flexible filtering system:

```
GET /api/v1/devices?status=enrolled&platform=ios&filter=name:contains:iPhone&sort=last_seen:desc
```

**Filter Operators:**
- `equals`, `not_equals`
- `contains`, `starts_with`, `ends_with`
- `greater_than`, `less_than`
- `in`, `not_in`

### Versioning Strategy

**URL Versioning:** `/api/v1/`, `/api/v2/`

**Version Support Policy:**
- Current version: Full support and new features
- Previous version: Bug fixes and security updates for 12 months
- Deprecated versions: 6-month sunset period with advance notice

### Caching Strategy

**Cache Headers:**
- `Cache-Control: max-age=300` for device lists
- `ETag` support for individual resources
- `Last-Modified` for conditional requests

**Cache Invalidation:**
- Automatic invalidation on resource updates
- Manual cache clearing via admin endpoints
- Time-based expiration for different resource types

## Security Considerations

### Authentication Flow

1. **Initial Authentication:**
   ```
   POST /api/v1/auth/token
   {
     "email": "admin@example.com",
     "password": "SecurePassword123!",
     "scope": ["devices:read", "devices:write", "commands:execute"]
   }
   ```

2. **Token Usage:**
   ```
   Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
   ```

3. **Token Refresh:**
   ```
   POST /api/v1/auth/token/refresh
   {
     "refresh_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
   }
   ```

### Authorization Scopes

| Scope | Description | Endpoints |
|-------|-------------|-----------|
| `devices:read` | View device information | GET /devices, GET /devices/{id} |
| `devices:write` | Modify device information | PATCH /devices/{id}, DELETE /devices/{id} |
| `devices:enroll` | Enroll new devices | POST /devices |
| `commands:execute` | Send commands to devices | POST /devices/{id}/commands |
| `profiles:read` | View configuration profiles | GET /profiles |
| `profiles:write` | Manage configuration profiles | POST /profiles, PUT /profiles/{id} |
| `apps:read` | View applications | GET /applications |
| `apps:write` | Manage applications | POST /applications, PUT /applications/{id} |
| `groups:read` | View device groups | GET /groups |
| `groups:write` | Manage device groups | POST /groups, PUT /groups/{id} |
| `webhooks:read` | View webhook subscriptions | GET /webhooks |
| `webhooks:write` | Manage webhook subscriptions | POST /webhooks, PUT /webhooks/{id} |
| `reports:read` | Generate reports | GET /reports/* |
| `admin:*` | Full administrative access | All endpoints |

### Input Validation

- **JSON Schema validation** for all request bodies
- **Parameter validation** for query parameters
- **File upload validation** for profiles and applications
- **SQL injection prevention** in all database queries
- **XSS protection** in text fields

### Data Privacy

- **PII encryption** for sensitive device data
- **Audit logging** for all data access
- **Data retention policies** with automatic cleanup
- **GDPR compliance** with data export/deletion capabilities

## Performance Considerations

### Database Optimization

- **Indexing strategy** for common query patterns
- **Read replicas** for report generation
- **Connection pooling** for database connections
- **Query optimization** with EXPLAIN analysis

### API Performance

- **Response compression** (gzip/brotli)
- **Connection keep-alive** for HTTP/1.1
- **HTTP/2 support** for multiplexing
- **CDN integration** for static assets

### Monitoring & Observability

- **Request/response logging** with structured format
- **Performance metrics** (response time, throughput)
- **Error rate monitoring** with alerting
- **Health check endpoints** for load balancers

### Scalability

- **Horizontal scaling** with stateless design
- **Load balancing** across multiple instances
- **Background job processing** for heavy operations
- **Microservice architecture** for component isolation

## Implementation Roadmap

### Phase 1: Core API (Weeks 1-4)
- Authentication system
- Device management endpoints
- Basic command execution
- OpenAPI specification

### Phase 2: Advanced Features (Weeks 5-8)
- Configuration profiles
- Application management
- Device groups
- Enhanced filtering/search

### Phase 3: Integration & Monitoring (Weeks 9-12)
- Webhook system
- Reporting endpoints
- Rate limiting
- Comprehensive monitoring

### Phase 4: Optimization & Scale (Weeks 13-16)
- Performance optimization
- Caching implementation
- Advanced security features
- SDK generation and documentation

## SDK Generation

The OpenAPI specification enables automatic SDK generation for multiple languages:

- **JavaScript/TypeScript** - npm package
- **Python** - PyPI package
- **Go** - Go module
- **Java** - Maven artifact
- **C#** - NuGet package
- **Ruby** - RubyGems
- **PHP** - Composer package

Each SDK includes:
- Type-safe method signatures
- Automatic serialization/deserialization
- Built-in error handling
- Authentication helpers
- Retry mechanisms
- Comprehensive documentation

## Conclusion

This API design provides a solid foundation for a modern, scalable MDM system that prioritizes developer experience while maintaining security and performance. The comprehensive OpenAPI specification ensures consistency across implementations and enables powerful tooling for both API providers and consumers.