const crypto = require('crypto');
const forge = require('node-forge');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');

class CertificateService {
  constructor() {
    this.caKeyPath = process.env.CA_KEY_PATH;
    this.caCertPath = process.env.CA_CERT_PATH;
    this.keySize = 2048;
    this.certificateValidityDays = 365;
  }

  /**
   * Generate identity certificate for device enrollment
   */
  async generateIdentityCertificate(options) {
    try {
      const {
        commonName,
        serialNumber,
        tenantId,
        validityDays = this.certificateValidityDays
      } = options;

      // Generate key pair
      const keys = forge.pki.rsa.generateKeyPair(this.keySize);
      
      // Create certificate
      const cert = forge.pki.createCertificate();
      cert.publicKey = keys.publicKey;
      cert.serialNumber = this.generateSerialNumber();
      
      // Set validity period
      cert.validity.notBefore = new Date();
      cert.validity.notAfter = new Date();
      cert.validity.notAfter.setDate(cert.validity.notBefore.getDate() + validityDays);

      // Set subject
      cert.setSubject([
        { name: 'commonName', value: commonName },
        { name: 'organizationName', value: `MDM-${tenantId}` },
        { name: 'organizationalUnitName', value: 'Device Management' },
        { name: 'countryName', value: 'US' }
      ]);

      // Set issuer (same as subject for self-signed, or load CA cert)
      if (this.caCertPath && this.caKeyPath) {
        const { caCert, caKey } = await this.loadCA();
        cert.setIssuer(caCert.subject.attributes);
        cert.sign(caKey, forge.md.sha256.create());
      } else {
        // Self-signed certificate
        cert.setIssuer(cert.subject.attributes);
        cert.sign(keys.privateKey, forge.md.sha256.create());
      }

      // Add extensions
      cert.setExtensions([
        {
          name: 'basicConstraints',
          cA: false
        },
        {
          name: 'keyUsage',
          keyCertSign: false,
          digitalSignature: true,
          nonRepudiation: true,
          keyEncipherment: true,
          dataEncipherment: true
        },
        {
          name: 'extKeyUsage',
          clientAuth: true,
          emailProtection: true
        },
        {
          name: 'subjectAltName',
          altNames: [
            {
              type: 2, // DNS
              value: commonName
            },
            {
              type: 6, // URI
              value: `urn:mobiledevice:${commonName}`
            }
          ]
        }
      ]);

      // Convert to PEM format
      const certPem = forge.pki.certificateToPem(cert);
      const keyPem = forge.pki.privateKeyToPem(keys.privateKey);

      // Generate PKCS#12 for device installation
      const p12Password = crypto.randomBytes(16).toString('hex');
      const p12 = forge.pkcs12.toPkcs12Asn1(
        keys.privateKey,
        cert,
        p12Password,
        {
          friendlyName: `MDM Identity - ${commonName}`,
          generateLocalKeyId: true
        }
      );
      const p12Buffer = Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary');

      const certificateInfo = {
        id: uuidv4(),
        commonName,
        serialNumber: cert.serialNumber,
        tenantId,
        pemData: certPem,
        keyData: keyPem,
        p12Data: p12Buffer.toString('base64'),
        password: p12Password,
        validFrom: cert.validity.notBefore,
        validUntil: cert.validity.notAfter,
        fingerprint: this.getCertificateFingerprint(cert),
        createdAt: new Date()
      };

      logger.enrollment.certificateIssued(certificateInfo, {
        serialNumber,
        keySize: this.keySize,
        validityDays
      });

      return certificateInfo;
    } catch (error) {
      logger.error('Failed to generate identity certificate:', error);
      throw error;
    }
  }

  /**
   * Process SCEP certificate request
   */
  async processSCEPRequest(certRequest, tenantId) {
    try {
      // Parse the SCEP request (simplified implementation)
      // In a real implementation, you would parse the PKCS#10 CSR
      
      const { challenge, csr } = certRequest;
      
      // Verify SCEP challenge
      if (!this.verifySCEPChallenge(challenge, tenantId)) {
        throw new Error('Invalid SCEP challenge');
      }

      // Parse CSR
      const csrForge = forge.pki.certificationRequestFromPem(csr);
      
      // Extract subject information
      const subject = csrForge.subject;
      const commonName = subject.getField('CN')?.value;
      
      if (!commonName) {
        throw new Error('Common name not found in CSR');
      }

      // Generate certificate based on CSR
      const certificate = await this.generateIdentityCertificate({
        commonName,
        tenantId,
        publicKey: csrForge.publicKey
      });

      return certificate;
    } catch (error) {
      logger.error('Failed to process SCEP request:', error);
      throw error;
    }
  }

  /**
   * Verify SCEP challenge
   */
  verifySCEPChallenge(challenge, tenantId) {
    // In a real implementation, you would verify the challenge against
    // a database of valid challenges or use a cryptographic verification
    
    // For now, we'll do a simple format check
    if (!challenge || typeof challenge !== 'string') {
      return false;
    }

    // Check if challenge is in expected format
    const challengeRegex = /^[a-zA-Z0-9_-]{16,64}$/;
    return challengeRegex.test(challenge);
  }

  /**
   * Generate SCEP challenge
   */
  generateSCEPChallenge(tenantId, deviceInfo = {}) {
    const timestamp = Date.now();
    const randomBytes = crypto.randomBytes(16).toString('hex');
    const challenge = `${tenantId}_${timestamp}_${randomBytes}`;
    
    logger.info('SCEP challenge generated:', {
      tenantId,
      deviceUdid: deviceInfo.udid,
      challengeLength: challenge.length
    });

    return challenge;
  }

  /**
   * Load CA certificate and private key
   */
  async loadCA() {
    try {
      const fs = require('fs');
      
      if (!this.caCertPath || !this.caKeyPath) {
        throw new Error('CA certificate and key paths not configured');
      }

      const caCertPem = fs.readFileSync(this.caCertPath, 'utf8');
      const caKeyPem = fs.readFileSync(this.caKeyPath, 'utf8');

      const caCert = forge.pki.certificateFromPem(caCertPem);
      const caKey = forge.pki.privateKeyFromPem(caKeyPem);

      return { caCert, caKey };
    } catch (error) {
      logger.error('Failed to load CA certificate and key:', error);
      throw error;
    }
  }

  /**
   * Generate certificate serial number
   */
  generateSerialNumber() {
    // Generate a random serial number (should be unique)
    const bytes = crypto.randomBytes(8);
    return bytes.toString('hex').toUpperCase();
  }

  /**
   * Get certificate fingerprint
   */
  getCertificateFingerprint(cert) {
    const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert));
    const hash = crypto.createHash('sha256');
    hash.update(Buffer.from(der.getBytes(), 'binary'));
    return hash.digest('hex').toUpperCase().match(/.{2}/g).join(':');
  }

  /**
   * Validate certificate
   */
  validateCertificate(certPem) {
    try {
      const cert = forge.pki.certificateFromPem(certPem);
      
      // Check validity period
      const now = new Date();
      if (now < cert.validity.notBefore || now > cert.validity.notAfter) {
        return {
          valid: false,
          reason: 'Certificate is expired or not yet valid'
        };
      }

      // Additional validation logic can be added here
      
      return {
        valid: true,
        subject: cert.subject,
        issuer: cert.issuer,
        serialNumber: cert.serialNumber,
        validFrom: cert.validity.notBefore,
        validUntil: cert.validity.notAfter,
        fingerprint: this.getCertificateFingerprint(cert)
      };
    } catch (error) {
      return {
        valid: false,
        reason: `Certificate validation failed: ${error.message}`
      };
    }
  }

  /**
   * Revoke certificate (placeholder for CRL implementation)
   */
  async revokeCertificate(serialNumber, reason = 'unspecified') {
    try {
      // In a real implementation, you would:
      // 1. Add certificate to CRL (Certificate Revocation List)
      // 2. Update OCSP responder
      // 3. Notify relevant parties

      logger.info('Certificate revoked:', {
        serialNumber,
        reason,
        timestamp: new Date()
      });

      return {
        success: true,
        serialNumber,
        reason,
        revokedAt: new Date()
      };
    } catch (error) {
      logger.error('Failed to revoke certificate:', error);
      throw error;
    }
  }

  /**
   * Generate CA certificate and key (for initial setup)
   */
  async generateCA(options = {}) {
    try {
      const {
        commonName = 'MDM Root CA',
        organizationName = 'MDM Organization',
        validityYears = 10
      } = options;

      // Generate key pair for CA
      const keys = forge.pki.rsa.generateKeyPair(this.keySize);
      
      // Create CA certificate
      const cert = forge.pki.createCertificate();
      cert.publicKey = keys.publicKey;
      cert.serialNumber = '01';
      
      // Set validity period
      cert.validity.notBefore = new Date();
      cert.validity.notAfter = new Date();
      cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + validityYears);

      // Set subject and issuer (same for self-signed CA)
      const attrs = [
        { name: 'commonName', value: commonName },
        { name: 'organizationName', value: organizationName },
        { name: 'organizationalUnitName', value: 'Certificate Authority' },
        { name: 'countryName', value: 'US' }
      ];
      
      cert.setSubject(attrs);
      cert.setIssuer(attrs);

      // Add CA extensions
      cert.setExtensions([
        {
          name: 'basicConstraints',
          cA: true,
          pathLenConstraint: 0
        },
        {
          name: 'keyUsage',
          keyCertSign: true,
          cRLSign: true
        },
        {
          name: 'subjectKeyIdentifier'
        }
      ]);

      // Sign the certificate
      cert.sign(keys.privateKey, forge.md.sha256.create());

      // Convert to PEM format
      const certPem = forge.pki.certificateToPem(cert);
      const keyPem = forge.pki.privateKeyToPem(keys.privateKey);

      logger.info('CA certificate generated:', {
        commonName,
        serialNumber: cert.serialNumber,
        validUntil: cert.validity.notAfter,
        fingerprint: this.getCertificateFingerprint(cert)
      });

      return {
        certificate: certPem,
        privateKey: keyPem,
        fingerprint: this.getCertificateFingerprint(cert),
        validUntil: cert.validity.notAfter
      };
    } catch (error) {
      logger.error('Failed to generate CA certificate:', error);
      throw error;
    }
  }

  /**
   * Get certificate information
   */
  getCertificateInfo(certPem) {
    try {
      const cert = forge.pki.certificateFromPem(certPem);
      
      return {
        subject: cert.subject.attributes.reduce((acc, attr) => {
          acc[attr.shortName || attr.name] = attr.value;
          return acc;
        }, {}),
        issuer: cert.issuer.attributes.reduce((acc, attr) => {
          acc[attr.shortName || attr.name] = attr.value;
          return acc;
        }, {}),
        serialNumber: cert.serialNumber,
        validFrom: cert.validity.notBefore,
        validUntil: cert.validity.notAfter,
        fingerprint: this.getCertificateFingerprint(cert),
        extensions: cert.extensions?.map(ext => ({
          name: ext.name,
          critical: ext.critical,
          value: ext.value
        })) || []
      };
    } catch (error) {
      throw new Error(`Failed to parse certificate: ${error.message}`);
    }
  }
}

module.exports = new CertificateService();