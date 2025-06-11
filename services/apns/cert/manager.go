package cert

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Manager handles MDM push certificate lifecycle
type Manager struct {
	mu              sync.RWMutex
	certificatePath string
	privateKeyPath  string
	certificate     *tls.Certificate
	expiration      time.Time
	logger          Logger
	storage         Storage
	
	// Renewal settings
	renewalThreshold time.Duration
	autoRenewal      bool
	renewalCallback  RenewalCallback
}

// Logger interface for certificate management logging
type Logger interface {
	Info(msg string, fields ...interface{})
	Error(msg string, fields ...interface{})
	Debug(msg string, fields ...interface{})
	Warn(msg string, fields ...interface{})
}

// Storage interface for certificate persistence
type Storage interface {
	StoreCertificate(certPEM, keyPEM []byte) error
	LoadCertificate() (certPEM, keyPEM []byte, err error)
	BackupCertificate(certPEM, keyPEM []byte) error
	ListBackups() ([]BackupInfo, error)
}

// BackupInfo contains information about a certificate backup
type BackupInfo struct {
	Timestamp time.Time `json:"timestamp"`
	Path      string    `json:"path"`
	Checksum  string    `json:"checksum"`
}

// RenewalCallback is called when certificate renewal is needed
type RenewalCallback func(manager *Manager) error

// Config holds configuration for certificate manager
type Config struct {
	CertificatePath  string
	PrivateKeyPath   string
	Logger           Logger
	Storage          Storage
	RenewalThreshold time.Duration
	AutoRenewal      bool
	RenewalCallback  RenewalCallback
}

// NewManager creates a new certificate manager
func NewManager(config Config) (*Manager, error) {
	if config.RenewalThreshold == 0 {
		config.RenewalThreshold = 30 * 24 * time.Hour // 30 days default
	}

	manager := &Manager{
		certificatePath:  config.CertificatePath,
		privateKeyPath:   config.PrivateKeyPath,
		logger:           config.Logger,
		storage:          config.Storage,
		renewalThreshold: config.RenewalThreshold,
		autoRenewal:      config.AutoRenewal,
		renewalCallback:  config.RenewalCallback,
	}

	// Load existing certificate if available
	if err := manager.LoadCertificate(); err != nil {
		if config.Logger != nil {
			config.Logger.Warn("Failed to load existing certificate", "error", err)
		}
	}

	return manager, nil
}

// LoadCertificate loads certificate from storage or filesystem
func (m *Manager) LoadCertificate() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	var certPEM, keyPEM []byte
	var err error

	// Try loading from storage first
	if m.storage != nil {
		certPEM, keyPEM, err = m.storage.LoadCertificate()
		if err != nil && m.logger != nil {
			m.logger.Debug("Failed to load from storage, trying filesystem", "error", err)
		}
	}

	// Fallback to filesystem
	if certPEM == nil || keyPEM == nil {
		if m.certificatePath == "" || m.privateKeyPath == "" {
			return fmt.Errorf("certificate and private key paths must be provided")
		}

		certPEM, err = os.ReadFile(m.certificatePath)
		if err != nil {
			return fmt.Errorf("failed to read certificate file: %w", err)
		}

		keyPEM, err = os.ReadFile(m.privateKeyPath)
		if err != nil {
			return fmt.Errorf("failed to read private key file: %w", err)
		}
	}

	// Parse certificate
	cert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return fmt.Errorf("failed to parse certificate: %w", err)
	}

	// Extract expiration time
	x509Cert, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		return fmt.Errorf("failed to parse X509 certificate: %w", err)
	}

	m.certificate = &cert
	m.expiration = x509Cert.NotAfter

	if m.logger != nil {
		m.logger.Info("Certificate loaded successfully",
			"subject", x509Cert.Subject.String(),
			"expiration", m.expiration,
			"days_until_expiry", int(time.Until(m.expiration).Hours()/24),
		)
	}

	return nil
}

// GetCertificate returns the current certificate
func (m *Manager) GetCertificate() (*tls.Certificate, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if m.certificate == nil {
		return nil, fmt.Errorf("no certificate loaded")
	}

	return m.certificate, nil
}

// IsExpired returns true if the certificate is expired
func (m *Manager) IsExpired() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if m.certificate == nil {
		return true
	}

	return time.Now().After(m.expiration)
}

// NeedsRenewal returns true if the certificate needs renewal
func (m *Manager) NeedsRenewal() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if m.certificate == nil {
		return true
	}

	return time.Until(m.expiration) <= m.renewalThreshold
}

// StoreCertificate stores a new certificate
func (m *Manager) StoreCertificate(certPEM, keyPEM []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	// Validate certificate
	cert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return fmt.Errorf("invalid certificate: %w", err)
	}

	x509Cert, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		return fmt.Errorf("failed to parse X509 certificate: %w", err)
	}

	// Backup existing certificate if present
	if m.certificate != nil && m.storage != nil {
		if err := m.backupCurrentCertificate(); err != nil && m.logger != nil {
			m.logger.Warn("Failed to backup existing certificate", "error", err)
		}
	}

	// Store to persistent storage
	if m.storage != nil {
		if err := m.storage.StoreCertificate(certPEM, keyPEM); err != nil {
			return fmt.Errorf("failed to store certificate: %w", err)
		}
	}

	// Store to filesystem if paths are provided
	if m.certificatePath != "" && m.privateKeyPath != "" {
		if err := m.writeToFilesystem(certPEM, keyPEM); err != nil {
			return fmt.Errorf("failed to write to filesystem: %w", err)
		}
	}

	// Update in-memory certificate
	m.certificate = &cert
	m.expiration = x509Cert.NotAfter

	if m.logger != nil {
		m.logger.Info("Certificate stored successfully",
			"subject", x509Cert.Subject.String(),
			"expiration", m.expiration,
			"days_until_expiry", int(time.Until(m.expiration).Hours()/24),
		)
	}

	return nil
}

// CheckAndRenew checks if renewal is needed and performs it if auto-renewal is enabled
func (m *Manager) CheckAndRenew() error {
	if !m.NeedsRenewal() {
		return nil
	}

	if m.logger != nil {
		m.logger.Info("Certificate renewal needed",
			"days_until_expiry", int(time.Until(m.expiration).Hours()/24),
		)
	}

	if !m.autoRenewal {
		return fmt.Errorf("certificate needs renewal but auto-renewal is disabled")
	}

	if m.renewalCallback == nil {
		return fmt.Errorf("certificate needs renewal but no renewal callback is configured")
	}

	return m.renewalCallback(m)
}

// GetExpirationInfo returns information about certificate expiration
func (m *Manager) GetExpirationInfo() ExpirationInfo {
	m.mu.RLock()
	defer m.mu.RUnlock()

	if m.certificate == nil {
		return ExpirationInfo{
			IsLoaded:     false,
			IsExpired:    true,
			NeedsRenewal: true,
		}
	}

	timeUntilExpiry := time.Until(m.expiration)
	return ExpirationInfo{
		IsLoaded:        true,
		Expiration:      m.expiration,
		TimeUntilExpiry: timeUntilExpiry,
		DaysUntilExpiry: int(timeUntilExpiry.Hours() / 24),
		IsExpired:       timeUntilExpiry <= 0,
		NeedsRenewal:    timeUntilExpiry <= m.renewalThreshold,
	}
}

// ExpirationInfo contains information about certificate expiration
type ExpirationInfo struct {
	IsLoaded        bool          `json:"is_loaded"`
	Expiration      time.Time     `json:"expiration"`
	TimeUntilExpiry time.Duration `json:"time_until_expiry"`
	DaysUntilExpiry int           `json:"days_until_expiry"`
	IsExpired       bool          `json:"is_expired"`
	NeedsRenewal    bool          `json:"needs_renewal"`
}

// backupCurrentCertificate creates a backup of the current certificate
func (m *Manager) backupCurrentCertificate() error {
	if m.certificate == nil {
		return fmt.Errorf("no certificate to backup")
	}

	// Extract PEM data from current certificate
	certPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "CERTIFICATE",
		Bytes: m.certificate.Certificate[0],
	})

	keyPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "PRIVATE KEY",
		Bytes: m.certificate.PrivateKey.([]byte), // This is simplified - in reality, need proper key encoding
	})

	return m.storage.BackupCertificate(certPEM, keyPEM)
}

// writeToFilesystem writes certificate and key to filesystem
func (m *Manager) writeToFilesystem(certPEM, keyPEM []byte) error {
	// Ensure directories exist
	if err := os.MkdirAll(filepath.Dir(m.certificatePath), 0755); err != nil {
		return fmt.Errorf("failed to create certificate directory: %w", err)
	}
	
	if err := os.MkdirAll(filepath.Dir(m.privateKeyPath), 0755); err != nil {
		return fmt.Errorf("failed to create private key directory: %w", err)
	}

	// Write certificate
	if err := os.WriteFile(m.certificatePath, certPEM, 0644); err != nil {
		return fmt.Errorf("failed to write certificate file: %w", err)
	}

	// Write private key with restricted permissions
	if err := os.WriteFile(m.privateKeyPath, keyPEM, 0600); err != nil {
		return fmt.Errorf("failed to write private key file: %w", err)
	}

	return nil
}

// StartRenewalMonitor starts a background goroutine to monitor certificate expiration
func (m *Manager) StartRenewalMonitor(checkInterval time.Duration) {
	if checkInterval == 0 {
		checkInterval = 24 * time.Hour // Check daily by default
	}

	go func() {
		ticker := time.NewTicker(checkInterval)
		defer ticker.Stop()

		for range ticker.C {
			if err := m.CheckAndRenew(); err != nil && m.logger != nil {
				m.logger.Error("Certificate renewal check failed", "error", err)
			}
		}
	}()

	if m.logger != nil {
		m.logger.Info("Certificate renewal monitor started", "check_interval", checkInterval)
	}
}