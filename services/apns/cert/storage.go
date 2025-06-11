package cert

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// FileStorage implements certificate storage using filesystem
type FileStorage struct {
	basePath    string
	backupPath  string
	maxBackups  int
}

// NewFileStorage creates a new file-based certificate storage
func NewFileStorage(basePath string, maxBackups int) *FileStorage {
	if maxBackups == 0 {
		maxBackups = 10
	}

	return &FileStorage{
		basePath:   basePath,
		backupPath: filepath.Join(basePath, "backups"),
		maxBackups: maxBackups,
	}
}

// StoreCertificate stores certificate and private key to filesystem
func (fs *FileStorage) StoreCertificate(certPEM, keyPEM []byte) error {
	// Ensure base directory exists
	if err := os.MkdirAll(fs.basePath, 0755); err != nil {
		return fmt.Errorf("failed to create base directory: %w", err)
	}

	certPath := filepath.Join(fs.basePath, "certificate.pem")
	keyPath := filepath.Join(fs.basePath, "private_key.pem")

	// Write certificate
	if err := os.WriteFile(certPath, certPEM, 0644); err != nil {
		return fmt.Errorf("failed to write certificate: %w", err)
	}

	// Write private key with restricted permissions
	if err := os.WriteFile(keyPath, keyPEM, 0600); err != nil {
		return fmt.Errorf("failed to write private key: %w", err)
	}

	return nil
}

// LoadCertificate loads certificate and private key from filesystem
func (fs *FileStorage) LoadCertificate() ([]byte, []byte, error) {
	certPath := filepath.Join(fs.basePath, "certificate.pem")
	keyPath := filepath.Join(fs.basePath, "private_key.pem")

	certPEM, err := os.ReadFile(certPath)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to read certificate: %w", err)
	}

	keyPEM, err := os.ReadFile(keyPath)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to read private key: %w", err)
	}

	return certPEM, keyPEM, nil
}

// BackupCertificate creates a backup of the certificate
func (fs *FileStorage) BackupCertificate(certPEM, keyPEM []byte) error {
	// Ensure backup directory exists
	if err := os.MkdirAll(fs.backupPath, 0755); err != nil {
		return fmt.Errorf("failed to create backup directory: %w", err)
	}

	timestamp := time.Now().Format("20060102_150405")
	backupDir := filepath.Join(fs.backupPath, timestamp)

	if err := os.MkdirAll(backupDir, 0755); err != nil {
		return fmt.Errorf("failed to create timestamped backup directory: %w", err)
	}

	certPath := filepath.Join(backupDir, "certificate.pem")
	keyPath := filepath.Join(backupDir, "private_key.pem")
	metaPath := filepath.Join(backupDir, "metadata.json")

	// Write certificate and key
	if err := os.WriteFile(certPath, certPEM, 0644); err != nil {
		return fmt.Errorf("failed to write backup certificate: %w", err)
	}

	if err := os.WriteFile(keyPath, keyPEM, 0600); err != nil {
		return fmt.Errorf("failed to write backup private key: %w", err)
	}

	// Create metadata
	certHash := sha256.Sum256(certPEM)
	keyHash := sha256.Sum256(keyPEM)
	
	metadata := BackupMetadata{
		Timestamp:         time.Now(),
		CertificateHash:   hex.EncodeToString(certHash[:]),
		PrivateKeyHash:    hex.EncodeToString(keyHash[:]),
		CertificateSize:   len(certPEM),
		PrivateKeySize:    len(keyPEM),
	}

	metadataBytes, err := json.MarshalIndent(metadata, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to marshal metadata: %w", err)
	}

	if err := os.WriteFile(metaPath, metadataBytes, 0644); err != nil {
		return fmt.Errorf("failed to write metadata: %w", err)
	}

	// Clean up old backups
	if err := fs.cleanupOldBackups(); err != nil {
		// Log warning but don't fail the backup operation
		fmt.Printf("Warning: failed to cleanup old backups: %v\n", err)
	}

	return nil
}

// ListBackups returns a list of available backups
func (fs *FileStorage) ListBackups() ([]BackupInfo, error) {
	entries, err := os.ReadDir(fs.backupPath)
	if err != nil {
		if os.IsNotExist(err) {
			return []BackupInfo{}, nil
		}
		return nil, fmt.Errorf("failed to read backup directory: %w", err)
	}

	var backups []BackupInfo
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}

		backupDir := filepath.Join(fs.backupPath, entry.Name())
		metaPath := filepath.Join(backupDir, "metadata.json")

		// Try to parse timestamp from directory name
		timestamp, err := time.Parse("20060102_150405", entry.Name())
		if err != nil {
			continue
		}

		// Try to load metadata for checksum
		var checksum string
		if metadataBytes, err := os.ReadFile(metaPath); err == nil {
			var metadata BackupMetadata
			if err := json.Unmarshal(metadataBytes, &metadata); err == nil {
				checksum = metadata.CertificateHash
			}
		}

		backups = append(backups, BackupInfo{
			Timestamp: timestamp,
			Path:      backupDir,
			Checksum:  checksum,
		})
	}

	// Sort by timestamp, newest first
	sort.Slice(backups, func(i, j int) bool {
		return backups[i].Timestamp.After(backups[j].Timestamp)
	})

	return backups, nil
}

// cleanupOldBackups removes old backups beyond the maximum count
func (fs *FileStorage) cleanupOldBackups() error {
	backups, err := fs.ListBackups()
	if err != nil {
		return err
	}

	if len(backups) <= fs.maxBackups {
		return nil
	}

	// Remove oldest backups
	toRemove := backups[fs.maxBackups:]
	for _, backup := range toRemove {
		if err := os.RemoveAll(backup.Path); err != nil {
			return fmt.Errorf("failed to remove old backup %s: %w", backup.Path, err)
		}
	}

	return nil
}

// BackupMetadata contains metadata about a certificate backup
type BackupMetadata struct {
	Timestamp         time.Time `json:"timestamp"`
	CertificateHash   string    `json:"certificate_hash"`
	PrivateKeyHash    string    `json:"private_key_hash"`
	CertificateSize   int       `json:"certificate_size"`
	PrivateKeySize    int       `json:"private_key_size"`
}

// EncryptedStorage wraps another storage implementation with encryption
type EncryptedStorage struct {
	underlying Storage
	key        []byte
	// In a real implementation, you would use proper encryption here
	// This is a placeholder for the encryption interface
}

// NewEncryptedStorage creates an encrypted storage wrapper
func NewEncryptedStorage(underlying Storage, key []byte) *EncryptedStorage {
	return &EncryptedStorage{
		underlying: underlying,
		key:        key,
	}
}

// StoreCertificate encrypts and stores certificate and private key
func (es *EncryptedStorage) StoreCertificate(certPEM, keyPEM []byte) error {
	// In a real implementation, encrypt certPEM and keyPEM here
	encryptedCert := es.encrypt(certPEM)
	encryptedKey := es.encrypt(keyPEM)
	
	return es.underlying.StoreCertificate(encryptedCert, encryptedKey)
}

// LoadCertificate loads and decrypts certificate and private key
func (es *EncryptedStorage) LoadCertificate() ([]byte, []byte, error) {
	encryptedCert, encryptedKey, err := es.underlying.LoadCertificate()
	if err != nil {
		return nil, nil, err
	}

	// In a real implementation, decrypt here
	certPEM := es.decrypt(encryptedCert)
	keyPEM := es.decrypt(encryptedKey)

	return certPEM, keyPEM, nil
}

// BackupCertificate encrypts and backs up certificate
func (es *EncryptedStorage) BackupCertificate(certPEM, keyPEM []byte) error {
	// In a real implementation, encrypt before backup
	encryptedCert := es.encrypt(certPEM)
	encryptedKey := es.encrypt(keyPEM)
	
	return es.underlying.BackupCertificate(encryptedCert, encryptedKey)
}

// ListBackups delegates to underlying storage
func (es *EncryptedStorage) ListBackups() ([]BackupInfo, error) {
	return es.underlying.ListBackups()
}

// encrypt is a placeholder for actual encryption implementation
func (es *EncryptedStorage) encrypt(data []byte) []byte {
	// TODO: Implement proper encryption (AES-GCM, ChaCha20-Poly1305, etc.)
	// This is just a placeholder
	return data
}

// decrypt is a placeholder for actual decryption implementation
func (es *EncryptedStorage) decrypt(data []byte) []byte {
	// TODO: Implement proper decryption
	// This is just a placeholder
	return data
}