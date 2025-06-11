const crypto = require('crypto');
const forge = require('node-forge');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');

class MobileConfigService {
  constructor() {
    this.mdmServerUrl = process.env.MDM_SERVER_URL || 'https://localhost:3000';
    this.checkinUrl = process.env.MDM_CHECKIN_URL || `${this.mdmServerUrl}/checkin`;
  }

  /**
   * Generate enrollment mobile configuration profile
   */
  async generateEnrollmentProfile(options) {
    try {
      const {
        deviceInfo,
        profile,
        identityCertificate,
        tenantId,
        scepChallenge,
        customPayloads = []
      } = options;

      const profileUUID = uuidv4();
      const mdmPayloadUUID = uuidv4();
      const identityPayloadUUID = uuidv4();
      const scepPayloadUUID = uuidv4();

      // Base configuration profile
      const mobileConfig = {
        PayloadIdentifier: `com.mdm.${tenantId}.enrollment`,
        PayloadUUID: profileUUID,
        PayloadType: 'Configuration',
        PayloadVersion: 1,
        PayloadDisplayName: profile.name || 'MDM Enrollment Profile',
        PayloadDescription: profile.description || 'Enrolls device into Mobile Device Management',
        PayloadOrganization: profile.organization || 'Organization',
        PayloadScope: 'System',
        PayloadRemovalDisallowed: !profile.allowRemoval,
        PayloadContent: []
      };

      // Add MDM payload
      const mdmPayload = this.createMDMPayload({
        payloadUUID: mdmPayloadUUID,
        identityPayloadUUID,
        deviceInfo,
        profile,
        tenantId
      });
      mobileConfig.PayloadContent.push(mdmPayload);

      // Add identity certificate payload if provided
      if (identityCertificate && identityCertificate.p12Data) {
        const identityPayload = this.createIdentityCertificatePayload({
          payloadUUID: identityPayloadUUID,
          certificate: identityCertificate,
          deviceInfo
        });
        mobileConfig.PayloadContent.push(identityPayload);
      }

      // Add SCEP payload if SCEP challenge is provided
      if (scepChallenge) {
        const scepPayload = this.createSCEPPayload({
          payloadUUID: scepPayloadUUID,
          challenge: scepChallenge,
          deviceInfo,
          tenantId
        });
        mobileConfig.PayloadContent.push(scepPayload);
      }

      // Add custom payloads
      mobileConfig.PayloadContent.push(...customPayloads);

      // Convert to XML plist format
      const plistContent = this.toPlist(mobileConfig);

      // Sign the configuration profile if signing certificate is available
      let signedContent;
      try {
        signedContent = await this.signMobileConfig(plistContent);
      } catch (signError) {
        logger.warn('Failed to sign mobile config, using unsigned version:', signError.message);
        signedContent = plistContent;
      }

      logger.info('Mobile config generated:', {
        profileUUID,
        deviceUDID: deviceInfo.udid,
        payloadCount: mobileConfig.PayloadContent.length,
        signed: signedContent !== plistContent
      });

      return {
        uuid: profileUUID,
        content: signedContent,
        contentType: 'application/x-apple-aspen-config',
        filename: `${deviceInfo.serialNumber || 'device'}_enrollment.mobileconfig`,
        size: Buffer.byteLength(signedContent, 'utf8')
      };
    } catch (error) {
      logger.error('Failed to generate mobile config:', error);
      throw error;
    }
  }

  /**
   * Create MDM payload
   */
  createMDMPayload(options) {
    const { payloadUUID, identityPayloadUUID, deviceInfo, profile, tenantId } = options;

    const mdmPayload = {
      PayloadType: 'com.apple.mdm',
      PayloadIdentifier: `com.mdm.${tenantId}.mdm`,
      PayloadUUID: payloadUUID,
      PayloadDisplayName: 'Mobile Device Management',
      PayloadDescription: 'Configures Mobile Device Management settings',
      PayloadVersion: 1,
      PayloadOrganization: profile.organization || 'Organization',
      
      // MDM Server Configuration
      ServerURL: `${this.mdmServerUrl}/mdm`,
      CheckInURL: this.checkinUrl,
      
      // Identity Certificate
      IdentityCertificateUUID: identityPayloadUUID,
      
      // Topic for APNs
      Topic: this.getMDMTopic(tenantId),
      
      // Server Capabilities
      ServerCapabilities: [
        'com.apple.mdm.per-user-connections'
      ],
      
      // Access Rights (bitfield)
      AccessRights: this.calculateAccessRights(profile),
      
      // Security Settings
      SignMessage: true,
      CheckOutWhenRemoved: true,
      
      // Platform-specific settings
      ...(deviceInfo.platform === 'macOS' && {
        UseDevelopmentAPNS: process.env.NODE_ENV === 'development'
      })
    };

    return mdmPayload;
  }

  /**
   * Create identity certificate payload
   */
  createIdentityCertificatePayload(options) {
    const { payloadUUID, certificate, deviceInfo } = options;

    return {
      PayloadType: 'com.apple.security.pkcs12',
      PayloadIdentifier: `com.mdm.identity.${deviceInfo.udid}`,
      PayloadUUID: payloadUUID,
      PayloadDisplayName: 'MDM Identity Certificate',
      PayloadDescription: 'Identity certificate for MDM authentication',
      PayloadVersion: 1,
      PayloadCertificateFileName: `${deviceInfo.serialNumber}_identity.p12`,
      PayloadContent: certificate.p12Data, // Base64 encoded P12 data
      Password: certificate.password || ''
    };
  }

  /**
   * Create SCEP payload
   */
  createSCEPPayload(options) {
    const { payloadUUID, challenge, deviceInfo, tenantId } = options;

    return {
      PayloadType: 'com.apple.security.scep',
      PayloadIdentifier: `com.mdm.${tenantId}.scep`,
      PayloadUUID: payloadUUID,
      PayloadDisplayName: 'SCEP Certificate',
      PayloadDescription: 'SCEP certificate enrollment',
      PayloadVersion: 1,
      
      // SCEP Configuration
      URL: `${this.mdmServerUrl}/scep`,
      Challenge: challenge,
      Subject: [
        ['CN', deviceInfo.udid],
        ['O', 'MDM Organization'],
        ['OU', tenantId]
      ],
      
      // Key Configuration
      Keysize: 2048,
      KeyType: 'RSA',
      KeyUsage: 5, // Digital Signature + Key Encipherment
      
      // Certificate Request
      CAFingerprint: this.getCAFingerprint(),
      
      // Advanced Options
      Retries: 3,
      RetryDelay: 10
    };
  }

  /**
   * Calculate MDM access rights bitfield
   */
  calculateAccessRights(profile) {
    // Default access rights
    let accessRights = 0;

    // Basic device management
    accessRights |= 1;    // Allow inspection of installed configuration profiles
    accessRights |= 2;    // Allow installation and removal of configuration profiles
    accessRights |= 4;    // Allow device lock and passcode removal
    accessRights |= 8;    // Allow device erase
    accessRights |= 16;   // Allow query of device information
    accessRights |= 32;   // Allow query of network information
    accessRights |= 64;   // Allow inspection of installed provisioning profiles
    accessRights |= 128;  // Allow installation and removal of provisioning profiles
    accessRights |= 256;  // Allow inspection of installed applications
    accessRights |= 512;  // Allow restriction-related queries
    accessRights |= 1024; // Allow security-related queries
    accessRights |= 2048; // Allow manipulation of settings
    accessRights |= 4096; // Allow app management

    // Additional rights based on profile configuration
    if (profile.depConfiguration) {
      accessRights |= 8192; // Allow managed app attributes
    }

    return accessRights;
  }

  /**
   * Get MDM topic for APNs
   */
  getMDMTopic(tenantId) {
    // Use environment variable or generate based on tenant
    return process.env.MDM_APNS_TOPIC || `com.mdm.${tenantId}`;
  }

  /**
   * Get CA certificate fingerprint
   */
  getCAFingerprint() {
    // This should return the SHA-1 fingerprint of your CA certificate
    // For now, return a placeholder
    return process.env.CA_CERT_FINGERPRINT || '01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67';
  }

  /**
   * Convert JavaScript object to Apple plist XML format
   */
  toPlist(obj) {
    const plistHeader = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n';
    const plistFooter = '</plist>';
    
    const convertValue = (value, indent = '') => {
      if (value === null || value === undefined) {
        return '';
      }
      
      if (typeof value === 'string') {
        return `${indent}<string>${this.escapeXml(value)}</string>\n`;
      }
      
      if (typeof value === 'number') {
        if (Number.isInteger(value)) {
          return `${indent}<integer>${value}</integer>\n`;
        } else {
          return `${indent}<real>${value}</real>\n`;
        }
      }
      
      if (typeof value === 'boolean') {
        return `${indent}<${value ? 'true' : 'false'}/>\n`;
      }
      
      if (value instanceof Date) {
        return `${indent}<date>${value.toISOString()}</date>\n`;
      }
      
      if (Buffer.isBuffer(value)) {
        return `${indent}<data>${value.toString('base64')}</data>\n`;
      }
      
      if (Array.isArray(value)) {
        let result = `${indent}<array>\n`;
        for (const item of value) {
          result += convertValue(item, indent + '  ');
        }
        result += `${indent}</array>\n`;
        return result;
      }
      
      if (typeof value === 'object') {
        let result = `${indent}<dict>\n`;
        for (const [key, val] of Object.entries(value)) {
          result += `${indent}  <key>${this.escapeXml(key)}</key>\n`;
          result += convertValue(val, indent + '  ');
        }
        result += `${indent}</dict>\n`;
        return result;
      }
      
      return '';
    };

    return plistHeader + convertValue(obj) + plistFooter;
  }

  /**
   * Escape XML special characters
   */
  escapeXml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Sign mobile configuration profile
   */
  async signMobileConfig(plistContent) {
    try {
      const signingCertPath = process.env.SIGNING_CERT_PATH;
      const signingKeyPath = process.env.SIGNING_KEY_PATH;
      
      if (!signingCertPath || !signingKeyPath) {
        throw new Error('Signing certificate and key paths not configured');
      }

      // Load signing certificate and private key
      const fs = require('fs');
      const signingCert = fs.readFileSync(signingCertPath, 'utf8');
      const signingKey = fs.readFileSync(signingKeyPath, 'utf8');

      // Create PKCS#7 signed data
      const p7 = forge.pkcs7.createSignedData();
      
      // Add content
      p7.content = forge.util.createBuffer(plistContent, 'utf8');
      
      // Add certificate
      const cert = forge.pki.certificateFromPem(signingCert);
      p7.addCertificate(cert);
      
      // Add signer
      const key = forge.pki.privateKeyFromPem(signingKey);
      p7.addSigner({
        key: key,
        certificate: cert,
        digestAlgorithm: forge.pki.oids.sha256,
        authenticatedAttributes: [{
          type: forge.pki.oids.contentTypes,
          value: forge.pki.oids.data
        }, {
          type: forge.pki.oids.messageDigest
        }, {
          type: forge.pki.oids.signingTime,
          value: new Date()
        }]
      });

      // Sign
      p7.sign();

      // Convert to DER format
      const derBytes = forge.asn1.toDer(p7.toAsn1()).getBytes();
      
      return Buffer.from(derBytes, 'binary');
    } catch (error) {
      logger.error('Failed to sign mobile config:', error);
      throw error;
    }
  }

  /**
   * Validate mobile configuration profile
   */
  validateMobileConfig(plistContent) {
    try {
      // Parse plist to validate structure
      const xml2js = require('xml2js');
      const parser = new xml2js.Parser();
      
      return new Promise((resolve, reject) => {
        parser.parseString(plistContent, (err, result) => {
          if (err) {
            reject(new Error(`Invalid plist format: ${err.message}`));
            return;
          }

          // Validate required fields
          const plist = result.plist;
          if (!plist || !plist.dict || !plist.dict[0]) {
            reject(new Error('Invalid plist structure'));
            return;
          }

          // Additional validation logic can be added here
          resolve({ valid: true, parsed: result });
        });
      });
    } catch (error) {
      throw new Error(`Mobile config validation failed: ${error.message}`);
    }
  }

  /**
   * Create Wi-Fi configuration payload
   */
  createWiFiPayload(options) {
    const { payloadUUID, ssid, password, security = 'WPA2', hidden = false } = options;

    return {
      PayloadType: 'com.apple.wifi.managed',
      PayloadIdentifier: `com.mdm.wifi.${ssid}`,
      PayloadUUID: payloadUUID || uuidv4(),
      PayloadDisplayName: `Wi-Fi (${ssid})`,
      PayloadDescription: `Wi-Fi settings for ${ssid}`,
      PayloadVersion: 1,
      
      SSID_STR: ssid,
      HIDDEN_NETWORK: hidden,
      AutoJoin: true,
      EncryptionType: security,
      
      ...(password && {
        Password: password
      }),
      
      ...(security === 'WPA2' && {
        Interface: 'BuiltInWireless'
      })
    };
  }

  /**
   * Create VPN configuration payload
   */
  createVPNPayload(options) {
    const {
      payloadUUID,
      serverAddress,
      username,
      password,
      vpnType = 'IPSec',
      connectionName
    } = options;

    return {
      PayloadType: 'com.apple.vpn.managed',
      PayloadIdentifier: `com.mdm.vpn.${connectionName}`,
      PayloadUUID: payloadUUID || uuidv4(),
      PayloadDisplayName: `VPN (${connectionName})`,
      PayloadDescription: `VPN configuration for ${connectionName}`,
      PayloadVersion: 1,
      
      UserDefinedName: connectionName,
      VPNType: vpnType,
      
      IPSec: {
        RemoteAddress: serverAddress,
        AuthenticationMethod: 'SharedSecret',
        ...(username && { XAuthName: username }),
        ...(password && { XAuthPassword: password })
      }
    };
  }
}

module.exports = new MobileConfigService();