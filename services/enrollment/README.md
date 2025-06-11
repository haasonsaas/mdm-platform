# MDM Enrollment Service

A comprehensive device enrollment microservice for Mobile Device Management (MDM) systems. This service handles both Apple Device Enrollment Program (DEP/ADE) automated enrollment and manual enrollment via `.mobileconfig` files.

## Features

### Core Enrollment Capabilities
- **DEP/ADE Integration**: Full Apple DEP/ADE API integration for automated device enrollment
- **Manual Enrollment**: Generate and serve `.mobileconfig` files for manual device enrollment
- **Device Identity Management**: Track device UDIDs, serial numbers, and enrollment status
- **Multi-tenant Isolation**: Support for multiple organizations with proper data isolation
- **Session Management**: Secure enrollment sessions with timeout and retry handling

### Security & Authentication
- **JWT Authentication**: Secure API access with role-based permissions
- **Certificate Management**: Generate and manage device identity certificates
- **Device Attestation**: Optional device attestation validation during enrollment
- **Rate Limiting**: Protect against abuse with configurable rate limits
- **Audit Logging**: Comprehensive security and enrollment event logging

### Enterprise Features
- **Enrollment Profiles**: Configurable enrollment profiles per tenant
- **Webhook Integration**: Real-time enrollment event notifications
- **Monitoring & Health Checks**: Built-in health checks and metrics
- **Graceful Error Handling**: Robust error handling with detailed logging
- **Database Support**: SQLite, PostgreSQL, and MySQL support

## Architecture

### Microservice Design
```
┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
│   DEP Service   │    │ Enrollment Svc  │    │ Certificate Svc │
│                 │    │                 │    │                 │
│ - Profile Mgmt  │    │ - Session Mgmt  │    │ - Identity Certs│
│ - Device Sync   │    │ - Config Gen    │    │ - SCEP Support  │
│ - Apple API     │    │ - Status Track  │    │ - Signing       │
└─────────────────┘    └─────────────────┘    └─────────────────┘
         │                       │                       │
         └───────────────────────┼───────────────────────┘
                                 │
         ┌─────────────────────────────────────────────────┐
         │              REST API Layer                     │
         │  - Authentication & Authorization               │
         │  - Rate Limiting & Security                     │
         │  - Multi-tenant Isolation                       │
         └─────────────────────────────────────────────────┘
                                 │
         ┌─────────────────────────────────────────────────┐
         │              Data Layer                         │
         │  - Device Records                               │
         │  - Enrollment Sessions                          │
         │  - Enrollment Profiles                          │
         └─────────────────────────────────────────────────┘
```

### Enrollment Flows

#### DEP/ADE Enrollment Flow
```
Apple DEP → Device Assignment → Profile Push → Device Enrollment → MDM Checkin
```

#### Manual Enrollment Flow
```
User Request → Profile Generation → Config Download → Device Install → MDM Checkin
```

## API Endpoints

### Enrollment Management
- `POST /api/v1/enrollment/dep/initiate` - Initiate DEP enrollment
- `POST /api/v1/enrollment/manual/initiate` - Initiate manual enrollment
- `POST /api/v1/enrollment/step` - Process enrollment step
- `GET /api/v1/enrollment/status/:sessionToken` - Get enrollment status
- `DELETE /api/v1/enrollment/:sessionToken` - Cancel enrollment

### DEP Management
- `GET /api/v1/dep/account` - Get DEP account info
- `POST /api/v1/dep/profiles` - Create DEP profile
- `GET /api/v1/dep/profiles` - List DEP profiles
- `POST /api/v1/dep/profiles/:id/assign` - Assign devices to profile
- `POST /api/v1/dep/sync` - Sync devices from DEP

### Device Management
- `GET /api/v1/devices` - List devices
- `GET /api/v1/devices/:id` - Get device details
- `PUT /api/v1/devices/:id` - Update device
- `DELETE /api/v1/devices/:id` - Remove device

### Health & Monitoring
- `GET /health` - Basic health check
- `GET /health/detailed` - Detailed component health
- `GET /health/metrics` - Service metrics

### Public Endpoints (No Auth)
- `GET /enroll/dep` - DEP enrollment landing page
- `GET /enroll/manual` - Manual enrollment landing page
- `GET /enroll/config/:sessionToken` - Download mobile config
- `POST /enroll/device-info` - Submit device information
- `POST /enroll/mdm-checkin` - MDM check-in endpoint

## Installation

### Prerequisites
- Node.js 18+
- Database (SQLite/PostgreSQL/MySQL)
- Apple DEP/ABM Account (for DEP features)
- SSL Certificates for production

### Quick Start

1. **Clone and Install**
```bash
git clone <repository>
cd mdm-enrollment-service
npm install
```

2. **Configure Environment**
```bash
cp .env.example .env
# Edit .env with your configuration
```

3. **Initialize Database**
```bash
npm run db:migrate
```

4. **Start Service**
```bash
# Development
npm run dev

# Production
npm start
```

### Environment Configuration

#### Required Variables
```env
# Security
JWT_SECRET=your-super-secret-jwt-key
ENCRYPTION_KEY=your-32-character-encryption-key

# Database
DB_TYPE=sqlite
DB_FILE=./database/enrollment.db

# MDM Server
MDM_SERVER_URL=https://your-mdm-server.com
MDM_CHECKIN_URL=https://your-mdm-server.com/checkin
```

#### Apple DEP Configuration
```env
APPLE_DEP_SERVER_TOKEN=your-dep-server-token
APPLE_DEP_CONSUMER_KEY=your-dep-consumer-key
APPLE_DEP_CONSUMER_SECRET=your-dep-consumer-secret
APPLE_DEP_ACCESS_TOKEN=your-dep-access-token
APPLE_DEP_ACCESS_SECRET=your-dep-access-secret
```

#### Certificate Paths
```env
MDM_PUSH_CERT_PATH=./certs/mdm_push_cert.pem
MDM_PUSH_KEY_PATH=./certs/mdm_push_key.pem
CA_CERT_PATH=./certs/ca_cert.pem
CA_KEY_PATH=./certs/ca_key.pem
SIGNING_CERT_PATH=./certs/signing_cert.pem
SIGNING_KEY_PATH=./certs/signing_key.pem
```

## Usage Examples

### Initiate DEP Enrollment
```javascript
const response = await fetch('/api/v1/enrollment/dep/initiate', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer <token>',
    'Content-Type': 'application/json',
    'X-Tenant-ID': 'company-a'
  },
  body: JSON.stringify({
    serialNumber: 'C02XD0AAJGH5',
    deviceName: 'John\'s MacBook Pro',
    model: 'MacBookPro18,1'
  })
});

const { sessionToken, enrollmentUrl } = await response.json();
```

### Manual Enrollment Flow
```javascript
// 1. Initiate enrollment
const initResponse = await fetch('/api/v1/enrollment/manual/initiate', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer <token>',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    email: 'user@company.com',
    authenticated: true
  })
});

const { sessionToken } = await initResponse.json();

// 2. Generate mobile config
const configUrl = `/enroll/config/${sessionToken}`;
// User downloads and installs the .mobileconfig file

// 3. Device submits information
await fetch('/enroll/device-info', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionToken,
    udid: 'A1B2C3D4E5F6...',
    serialNumber: 'C02XD0AAJGH5',
    deviceName: 'John\'s iPhone',
    model: 'iPhone14,2',
    osVersion: '16.0'
  })
});

// 4. MDM check-in
await fetch('/enroll/mdm-checkin', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionToken,
    token: '<push-token>',
    pushMagic: '<push-magic>',
    unlockToken: '<unlock-token>'
  })
});
```

### Create DEP Profile
```javascript
const profile = await fetch('/api/v1/dep/profiles', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer <token>',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    name: 'Corporate iOS Profile',
    enrollmentUrl: 'https://mdm.company.com/enroll/dep',
    isSupervised: true,
    isMandatory: true,
    supportEmail: 'support@company.com',
    skipSetupItems: ['Passcode', 'Biometric', 'Payment']
  })
});
```

## Multi-Tenancy

The service supports multi-tenant deployments with proper data isolation:

### Tenant Identification
```javascript
// Via header
headers: { 'X-Tenant-ID': 'company-a' }

// Via JWT token (preferred)
const token = jwt.sign({
  userId: 'user123',
  tenantId: 'company-a',
  roles: ['admin']
}, JWT_SECRET);
```

### Tenant-Specific Configuration
```env
# Enable tenant isolation
TENANT_ISOLATION_ENABLED=true

# Per-tenant configuration
TENANT_CONFIG_COMPANY_A='{"features":{"depEnrollment":true}}'
```

## Security Considerations

### Production Deployment
1. **Use HTTPS**: All enrollment endpoints must use SSL/TLS
2. **Certificate Security**: Store certificates securely with proper permissions
3. **JWT Secrets**: Use strong, unique JWT secrets per environment
4. **Rate Limiting**: Configure appropriate rate limits for your use case
5. **Monitoring**: Set up monitoring and alerting for security events

### Device Attestation
Enable device attestation for additional security:
```env
REQUIRE_DEVICE_ATTESTATION=true
```

## Development

### Project Structure
```
src/
├── app.js                 # Application entry point
├── controllers/           # API route handlers
│   ├── enrollmentController.js
│   ├── depController.js
│   ├── deviceController.js
│   └── healthController.js
├── services/              # Business logic
│   ├── enrollmentService.js
│   ├── depService.js
│   ├── mobileConfigService.js
│   └── certificateService.js
├── models/                # Data models
│   ├── Device.js
│   ├── EnrollmentProfile.js
│   └── EnrollmentSession.js
├── middleware/            # Express middleware
│   ├── auth.js
│   ├── tenant.js
│   └── errorHandler.js
├── config/                # Configuration
│   └── database.js
└── utils/                 # Utilities
    └── logger.js
```

### Running Tests
```bash
npm test
npm run test:watch
npm run test:coverage
```

### Contributing
1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests
5. Submit a pull request

## Monitoring & Observability

### Health Checks
- `/health` - Basic health status
- `/health/detailed` - Component health details
- `/health/readiness` - Kubernetes readiness probe
- `/health/liveness` - Kubernetes liveness probe
- `/health/metrics` - Service metrics

### Logging
The service provides structured logging with multiple levels:
- Security events (authentication, enrollment)
- Performance metrics
- Error tracking
- Audit trails

### Metrics
Built-in metrics include:
- Device enrollment counts
- Session statistics
- Performance timings
- Error rates

## Troubleshooting

### Common Issues

1. **DEP API Errors**
   - Verify Apple DEP credentials
   - Check server token validity
   - Ensure proper OAuth signature

2. **Certificate Issues**
   - Verify certificate paths and permissions
   - Check certificate validity dates
   - Ensure proper certificate chain

3. **Database Connection**
   - Check database configuration
   - Verify connection permissions
   - Review database logs

### Debug Mode
Enable debug logging:
```env
LOG_LEVEL=debug
NODE_ENV=development
```

## License

MIT License - see LICENSE file for details.

## Support

For support and questions:
- Create an issue in the repository
- Check the troubleshooting guide
- Review the API documentation