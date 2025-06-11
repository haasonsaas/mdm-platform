# MDM Platform - Developer-First macOS Device Management

A modern, API-driven macOS MDM platform designed for developers and DevOps teams. Think "Kandji for builders" - complete API coverage, GitOps-friendly, and event-driven architecture.

## 🏗️ Architecture

This monorepo contains the core components of our MDM platform:

- **`services/apns/`** - Apple Push Notification service integration (Go)
- **`services/enrollment/`** - Device enrollment service with DEP/ADE support (Node.js)
- **`services/command-queue/`** - Command dispatch and response handling (Python)
- **`services/api/`** - REST API and webhook system (Node.js)
- **`database/`** - PostgreSQL schemas and migrations
- **`docs/`** - API documentation and specifications

## 🚀 Quick Start

```bash
# Start all services
docker-compose up -d

# Initialize database
cd database && ./migrate.sh

# Test API
curl http://localhost:8080/api/v1/health
```

## 🎯 Key Features

- **Complete API Coverage** - Every Apple MDM capability exposed via REST API
- **Declarative Device Management** - Day-0 support for Apple's latest DDM features
- **Real-time Events** - Webhooks and server-sent events for all device state changes
- **GitOps Ready** - Terraform provider and infrastructure-as-code support
- **Developer Experience** - OpenAPI specs, auto-generated SDKs, comprehensive docs

## 📊 Status

- ✅ APNs Infrastructure
- ✅ Device Enrollment (DEP/ADE + Manual)
- ✅ Command Queue System
- ✅ REST API Design
- ✅ Database Schema
- 🚧 Web UI (coming soon)
- 🚧 Terraform Provider (coming soon)

## 🔧 Development

Each service can be developed independently. See individual service READMEs for specific setup instructions.

## 📝 License

MIT License - see LICENSE file for details.