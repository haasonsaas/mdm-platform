# MDM Platform - Open Source macOS Device Management

An open source, API-driven macOS MDM platform designed for developers and DevOps teams. Build your own device management solution with complete API coverage, GitOps-friendly architecture, and event-driven design.

## 🏗️ Architecture

This monorepo contains the core components of our MDM platform:

- **`services/apns/`** - Apple Push Notification service integration (Go)
- **`services/enrollment/`** - Device enrollment service with DEP/ADE support (Node.js)
- **`services/command-queue/`** - Command dispatch and response handling (Python)
- **`services/api/`** - REST API and webhook system (Node.js)
- **`database/`** - PostgreSQL schemas and migrations
- **`docs/`** - API documentation and specifications

## 🚀 Quick Start

### Prerequisites
- Docker and Docker Compose
- Node.js 18+ (for local development)
- Python 3.8+ (for command-queue service)
- PostgreSQL 13+ (or use Docker)

### Setup

1. Clone the repository:
```bash
git clone https://github.com/yourusername/mdm-platform.git
cd mdm-platform
```

2. Copy environment example and configure:
```bash
cp .env.example .env
# Edit .env with your configuration
```

3. Start all services:
```bash
docker-compose up -d
```

4. Initialize database:
```bash
cd database && ./migrate.sh
```

5. Test API:
```bash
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

## 🤝 Contributing

We welcome contributions! Please see our [Contributing Guide](CONTRIBUTING.md) for details.

### Development Setup

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📝 License

MIT License - see [LICENSE](LICENSE) file for details.

## ⚠️ Important Security Notes

Before deploying to production:
1. Change all default passwords and secrets
2. Configure proper SSL/TLS certificates
3. Set up proper authentication for all services
4. Review and update security configurations
5. Enable audit logging

## 🙏 Acknowledgments

- Apple MDM documentation and specifications
- The open source community for inspiration and tools

## 📞 Support

- Create an issue for bugs or feature requests
- Join our community discussions
- Check the [documentation](docs/) for detailed guides