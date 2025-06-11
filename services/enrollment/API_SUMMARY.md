# MDM Enrollment Service - API Summary

## Overview

The MDM Enrollment Service provides a comprehensive REST API for managing device enrollment in Mobile Device Management systems. It supports both Apple DEP/ADE automated enrollment and manual enrollment via `.mobileconfig` files.

## Architecture

### Core Components

1. **Enrollment Service** - Manages enrollment sessions and workflows
2. **DEP Service** - Handles Apple DEP/ADE integration
3. **Certificate Service** - Issues and manages device identity certificates
4. **Mobile Config Service** - Generates `.mobileconfig` profiles
5. **Webhook Service** - Sends real-time enrollment notifications

### Data Models

- **Device** - Device records with UDID, serial number, enrollment status
- **EnrollmentProfile** - Configuration profiles for enrollment policies
- **EnrollmentSession** - Tracks enrollment progress and attempts

## API Endpoints

### Authentication
All API endpoints (except public enrollment endpoints) require JWT authentication:
```
Authorization: Bearer <jwt-token>
```

### Core Enrollment APIs

#### Initiate DEP Enrollment
```http
POST /api/v1/enrollment/dep/initiate
Content-Type: application/json
Authorization: Bearer <token>

{
  "serialNumber": "C02XD0AAJGH5",
  "deviceName": "John's MacBook Pro",
  "model": "MacBookPro18,1",
  "deviceType": "Mac"
}
```

#### Initiate Manual Enrollment
```http
POST /api/v1/enrollment/manual/initiate
Content-Type: application/json
Authorization: Bearer <token>

{
  "email": "user@company.com",
  "profileId": "uuid-optional",
  "authenticated": true
}
```

#### Process Enrollment Step
```http
POST /api/v1/enrollment/step
Content-Type: application/json

{
  "sessionToken": "session-token-from-initiation",
  "step": "device_info",
  "data": {
    "udid": "A1B2C3D4E5F6...",
    "serialNumber": "C02XD0AAJGH5",
    "deviceName": "John's iPhone",
    "model": "iPhone14,2",
    "osVersion": "16.0",
    "platform": "iOS"
  }
}
```

### DEP Management APIs

#### Create DEP Profile
```http
POST /api/v1/dep/profiles
Content-Type: application/json
Authorization: Bearer <token>

{
  "name": "Corporate iOS Profile",
  "enrollmentUrl": "https://mdm.company.com/enroll/dep",
  "isSupervised": true,
  "isMandatory": true,
  "supportEmail": "support@company.com",
  "skipSetupItems": ["Passcode", "Biometric", "Payment"]
}
```

#### Sync Devices from DEP
```http
POST /api/v1/dep/sync
Content-Type: application/json
Authorization: Bearer <token>

{
  "cursor": "optional-pagination-cursor"
}
```

### Device Management APIs

#### List Devices
```http
GET /api/v1/devices?status=Enrolled&limit=20&offset=0
Authorization: Bearer <token>
```

#### Get Device Details
```http
GET /api/v1/devices/{device-id}
Authorization: Bearer <token>
```

#### Update Device
```http
PUT /api/v1/devices/{device-id}
Content-Type: application/json
Authorization: Bearer <token>

{
  "deviceName": "Updated Device Name",
  "assignedUser": "user@company.com",
  "organizationUnit": "IT Department",
  "tags": ["laptop", "executive"]
}
```

### Public Enrollment Endpoints

#### Download Mobile Config
```http
GET /enroll/config/{session-token}
```
Returns: `.mobileconfig` file for device installation

#### Submit Device Information
```http
POST /enroll/device-info
Content-Type: application/json

{
  "sessionToken": "session-token",
  "udid": "device-udid",
  "serialNumber": "device-serial",
  "deviceName": "Device Name",
  "model": "iPhone14,2",
  "osVersion": "16.0"
}
```

#### MDM Check-in
```http
POST /enroll/mdm-checkin
Content-Type: application/json

{
  "sessionToken": "session-token",
  "token": "apns-push-token",
  "pushMagic": "push-magic-value",
  "unlockToken": "unlock-token"
}
```

## Enrollment Flows

### DEP/ADE Enrollment Flow

1. **Initiate** - POST `/api/v1/enrollment/dep/initiate`
   - Creates enrollment session
   - Returns session token and enrollment URL

2. **Device Contact** - Device contacts enrollment URL
   - GET `/enroll/dep?session={token}`

3. **Device Info** - Device submits information
   - POST `/enroll/device-info`

4. **Mobile Config** - Service generates configuration
   - GET `/enroll/config/{session-token}`

5. **MDM Check-in** - Device installs profile and checks in
   - POST `/enroll/mdm-checkin`

6. **Complete** - Enrollment marked as complete

### Manual Enrollment Flow

1. **Initiate** - POST `/api/v1/enrollment/manual/initiate`
   - User or admin initiates enrollment
   - Returns session token and enrollment URL

2. **User Access** - User visits enrollment URL
   - GET `/enroll/manual?session={token}`

3. **Config Download** - User downloads mobile config
   - GET `/enroll/config/{session-token}`

4. **Device Install** - User installs `.mobileconfig` on device

5. **Device Info** - Device submits information
   - POST `/enroll/device-info`

6. **MDM Check-in** - Device checks in with MDM
   - POST `/enroll/mdm-checkin`

7. **Complete** - Enrollment marked as complete

## Multi-Tenancy

### Tenant Identification
```http
X-Tenant-ID: company-a
```
Or via JWT token payload containing `tenantId`

### Tenant Isolation
- All data is isolated by tenant ID
- Cross-tenant access blocked unless user has multi-tenant role
- Tenant-specific configuration and branding

## Security Features

### Authentication Methods
- **JWT Tokens** - For API access with role-based permissions
- **API Keys** - For service-to-service communication
- **Optional Auth** - For public enrollment endpoints

### Device Security
- **Device Attestation** - Optional hardware-based device validation
- **Certificate Management** - Issues identity certificates for devices
- **Secure Sessions** - Time-limited enrollment sessions with retry limits

### Rate Limiting
- 100 requests per 15 minutes per IP for API endpoints
- 10 enrollment attempts per 15 minutes per IP for enrollment endpoints

## Monitoring & Health

### Health Check Endpoints
```http
GET /health                # Basic health status
GET /health/detailed       # Component health details  
GET /health/readiness      # Kubernetes readiness probe
GET /health/liveness       # Kubernetes liveness probe
GET /health/metrics        # Service metrics
```

### Webhook Notifications
Configurable webhooks for enrollment events:
- `enrollment_started`
- `enrollment_completed` 
- `enrollment_failed`
- `device_status_changed`

Example webhook payload:
```json
{
  "id": "webhook-id",
  "timestamp": "2023-01-01T00:00:00Z",
  "type": "enrollment",
  "event": "enrollment_completed",
  "device": {
    "udid": "device-udid",
    "serialNumber": "device-serial",
    "deviceName": "Device Name",
    "enrollmentStatus": "Enrolled"
  },
  "tenantId": "company-a"
}
```

## Error Handling

### Standard Error Response
```json
{
  "error": "Error Type",
  "message": "Human readable error message",
  "timestamp": "2023-01-01T00:00:00Z",
  "requestId": "request-id"
}
```

### Common Status Codes
- `200` - Success
- `201` - Created
- `400` - Bad Request / Validation Error
- `401` - Unauthorized
- `403` - Forbidden
- `404` - Not Found
- `409` - Conflict (duplicate resource)
- `429` - Rate Limited
- `500` - Internal Server Error
- `503` - Service Unavailable

## Environment Configuration

### Required Variables
```env
JWT_SECRET=your-secret-key
MDM_SERVER_URL=https://your-mdm-server.com
DB_TYPE=sqlite|postgres|mysql
```

### Apple DEP Configuration
```env
APPLE_DEP_SERVER_TOKEN=your-server-token
APPLE_DEP_CONSUMER_KEY=your-consumer-key
APPLE_DEP_CONSUMER_SECRET=your-consumer-secret
APPLE_DEP_ACCESS_TOKEN=your-access-token
APPLE_DEP_ACCESS_SECRET=your-access-secret
```

### Certificate Paths
```env
CA_CERT_PATH=./certs/ca_cert.pem
CA_KEY_PATH=./certs/ca_key.pem
SIGNING_CERT_PATH=./certs/signing_cert.pem
SIGNING_KEY_PATH=./certs/signing_key.pem
```

## Development & Testing

### Mock Mode
Enable mock DEP API for development:
```env
MOCK_APPLE_DEP=true
```

### Database Support
- **SQLite** - For development/testing
- **PostgreSQL** - For production
- **MySQL/MariaDB** - Alternative production option

### Docker Support
```bash
# Development
docker-compose up

# Production
docker build -t mdm-enrollment-service .
docker run -p 3000:3000 mdm-enrollment-service
```

## API Client Examples

### Node.js/JavaScript
```javascript
const axios = require('axios');

const client = axios.create({
  baseURL: 'https://mdm-enrollment.company.com/api/v1',
  headers: {
    'Authorization': 'Bearer ' + token,
    'Content-Type': 'application/json',
    'X-Tenant-ID': 'company-a'
  }
});

// Initiate manual enrollment
const response = await client.post('/enrollment/manual/initiate', {
  email: 'user@company.com',
  authenticated: true
});
```

### Python
```python
import requests

headers = {
    'Authorization': f'Bearer {token}',
    'Content-Type': 'application/json',
    'X-Tenant-ID': 'company-a'
}

# List devices
response = requests.get(
    'https://mdm-enrollment.company.com/api/v1/devices',
    headers=headers,
    params={'status': 'Enrolled', 'limit': 20}
)
```

### cURL
```bash
# Get enrollment status
curl -X GET \
  "https://mdm-enrollment.company.com/api/v1/enrollment/status/session-token" \
  -H "Authorization: Bearer $TOKEN" \
  -H "X-Tenant-ID: company-a"
```

This MDM Enrollment Service provides a complete, production-ready solution for device enrollment with comprehensive API coverage, security features, and enterprise-grade capabilities.