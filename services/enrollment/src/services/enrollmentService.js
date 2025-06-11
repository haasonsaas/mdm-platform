const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const Device = require('../models/Device');
const EnrollmentProfile = require('../models/EnrollmentProfile');
const EnrollmentSession = require('../models/EnrollmentSession');
const mobileConfigService = require('./mobileConfigService');
const certificateService = require('./certificateService');
const depService = require('./depService');
const webhookService = require('./webhookService');

class EnrollmentService {
  constructor() {
    this.enrollmentTimeoutMinutes = parseInt(process.env.ENROLLMENT_TIMEOUT_MINUTES) || 30;
    this.maxAttempts = parseInt(process.env.MAX_ENROLLMENT_ATTEMPTS) || 3;
    this.requireDeviceAttestation = process.env.REQUIRE_DEVICE_ATTESTATION === 'true';
  }

  /**
   * Initiate DEP enrollment for a device
   */
  async initiateDEPEnrollment(deviceInfo, tenantId = 'default') {
    try {
      // Find or create device
      let device = await Device.findBySerialNumber(deviceInfo.serialNumber, tenantId);
      
      if (!device) {
        device = await Device.create({
          serialNumber: deviceInfo.serialNumber,
          deviceName: deviceInfo.deviceName,
          model: deviceInfo.model,
          deviceType: deviceInfo.deviceType || 'Unknown',
          enrollmentMethod: 'DEP',
          enrollmentStatus: 'Pending',
          tenantId
        });
      }

      // Get DEP profile for tenant
      const profile = await EnrollmentProfile.findDefaultForTenant(tenantId, 'DEP');
      if (!profile) {
        throw new Error('No DEP enrollment profile configured for tenant');
      }

      // Create enrollment session
      const sessionToken = this.generateSessionToken();
      const expiresAt = new Date(Date.now() + this.enrollmentTimeoutMinutes * 60 * 1000);

      const session = await EnrollmentSession.create({
        sessionToken,
        enrollmentType: 'DEP',
        deviceSerialNumber: device.serialNumber,
        tenantId,
        profileId: profile.id,
        expiresAt,
        maxAttempts: profile.maxEnrollmentAttempts || this.maxAttempts,
        enrollmentData: {
          device_info: deviceInfo,
          dep_profile_uuid: device.depProfile?.profileUuid
        }
      });

      // Generate enrollment URL
      const enrollmentUrl = this.generateEnrollmentUrl(sessionToken, 'dep');

      logger.info('DEP enrollment initiated:', {
        deviceSerial: device.serialNumber,
        sessionToken,
        tenantId
      });

      return {
        sessionToken,
        enrollmentUrl,
        device: device.toSafeJSON(),
        profile: profile.name,
        expiresAt
      };
    } catch (error) {
      logger.error('Failed to initiate DEP enrollment:', error);
      throw error;
    }
  }

  /**
   * Initiate manual enrollment
   */
  async initiateManualEnrollment(userInfo, tenantId = 'default', profileId = null) {
    try {
      // Get enrollment profile
      let profile;
      if (profileId) {
        profile = await EnrollmentProfile.findByPk(profileId);
        if (!profile || profile.tenantId !== tenantId) {
          throw new Error('Enrollment profile not found or access denied');
        }
      } else {
        profile = await EnrollmentProfile.findDefaultForTenant(tenantId, 'Manual');
      }

      if (!profile) {
        throw new Error('No manual enrollment profile configured for tenant');
      }

      // Validate user authorization if required
      if (profile.allowedUsers && profile.allowedUsers.length > 0) {
        if (!userInfo.email || !profile.allowedUsers.includes(userInfo.email)) {
          throw new Error('User not authorized for enrollment');
        }
      }

      // Create enrollment session
      const sessionToken = this.generateSessionToken();
      const expiresAt = new Date(Date.now() + this.enrollmentTimeoutMinutes * 60 * 1000);

      const session = await EnrollmentSession.create({
        sessionToken,
        enrollmentType: 'Manual',
        tenantId,
        profileId: profile.id,
        enrollingUser: userInfo.email,
        isUserAuthenticated: !!userInfo.authenticated,
        expiresAt,
        maxAttempts: profile.maxEnrollmentAttempts || this.maxAttempts,
        enrollmentData: {
          user_info: userInfo
        }
      });

      // Generate enrollment URL
      const enrollmentUrl = this.generateEnrollmentUrl(sessionToken, 'manual');

      logger.info('Manual enrollment initiated:', {
        sessionToken,
        enrollingUser: userInfo.email,
        tenantId
      });

      return {
        sessionToken,
        enrollmentUrl,
        profile: profile.name,
        expiresAt
      };
    } catch (error) {
      logger.error('Failed to initiate manual enrollment:', error);
      throw error;
    }
  }

  /**
   * Process enrollment step
   */
  async processEnrollmentStep(sessionToken, step, data = {}) {
    try {
      const session = await EnrollmentSession.findByToken(sessionToken);
      if (!session) {
        throw new Error('Enrollment session not found');
      }

      if (!session.canAttempt()) {
        throw new Error('Enrollment session expired or max attempts reached');
      }

      switch (step) {
        case 'device_info':
          return await this.processDeviceInfo(session, data);
        case 'generate_config':
          return await this.generateMobileConfig(session);
        case 'certificate_request':
          return await this.processCertificateRequest(session, data);
        case 'mdm_checkin':
          return await this.processMDMCheckin(session, data);
        case 'complete':
          return await this.completeEnrollment(session);
        default:
          throw new Error(`Unknown enrollment step: ${step}`);
      }
    } catch (error) {
      logger.error('Failed to process enrollment step:', error);
      throw error;
    }
  }

  /**
   * Process device information step
   */
  async processDeviceInfo(session, deviceInfo) {
    try {
      // Validate device info
      if (!deviceInfo.udid || !deviceInfo.serialNumber) {
        throw new Error('Device UDID and serial number are required');
      }

      // Get enrollment profile
      const profile = await EnrollmentProfile.findByPk(session.profileId);
      
      // Validate device against profile
      const validation = profile.validateForDevice(deviceInfo);
      if (!validation.valid) {
        throw new Error(validation.reason);
      }

      // Check for existing device
      let device = await Device.findByUDID(deviceInfo.udid, session.tenantId);
      
      if (device && device.enrollmentStatus === 'Enrolled') {
        throw new Error('Device is already enrolled');
      }

      // Update session with device info
      await session.addDeviceInfo(deviceInfo);
      await session.updateStep('device_info', {
        device_validated: true,
        validation_passed: true
      });

      // Create or update device record
      if (!device) {
        device = await Device.create({
          udid: deviceInfo.udid,
          serialNumber: deviceInfo.serialNumber,
          deviceName: deviceInfo.deviceName,
          model: deviceInfo.model,
          modelName: deviceInfo.modelName,
          productName: deviceInfo.productName,
          osVersion: deviceInfo.osVersion,
          buildVersion: deviceInfo.buildVersion,
          deviceType: deviceInfo.deviceType,
          platform: deviceInfo.platform,
          enrollmentMethod: session.enrollmentType,
          enrollmentStatus: 'InProgress',
          tenantId: session.tenantId,
          isSupervised: deviceInfo.isSupervised || false
        });
      } else {
        // Update existing device
        await device.update({
          deviceName: deviceInfo.deviceName,
          model: deviceInfo.model,
          modelName: deviceInfo.modelName,
          productName: deviceInfo.productName,
          osVersion: deviceInfo.osVersion,
          buildVersion: deviceInfo.buildVersion,
          deviceType: deviceInfo.deviceType,
          platform: deviceInfo.platform,
          enrollmentStatus: 'InProgress',
          isSupervised: deviceInfo.isSupervised || false
        });
      }

      logger.info('Device info processed:', {
        udid: deviceInfo.udid,
        sessionToken: session.sessionToken
      });

      return {
        success: true,
        device: device.toSafeJSON(),
        nextStep: 'generate_config'
      };
    } catch (error) {
      await session.recordAttempt(false, error.message);
      throw error;
    }
  }

  /**
   * Generate mobile configuration profile
   */
  async generateMobileConfig(session) {
    try {
      const profile = await EnrollmentProfile.findByPk(session.profileId);
      const deviceInfo = session.enrollmentData?.device_info;

      if (!deviceInfo) {
        throw new Error('Device information not available');
      }

      // Generate identity certificate
      const identityCert = await certificateService.generateIdentityCertificate({
        commonName: deviceInfo.udid,
        serialNumber: deviceInfo.serialNumber,
        tenantId: session.tenantId
      });

      // Generate mobile config
      const mobileConfig = await mobileConfigService.generateEnrollmentProfile({
        deviceInfo,
        profile,
        identityCertificate: identityCert,
        tenantId: session.tenantId
      });

      // Update session
      await session.updateStep('generate_config', {
        mobile_config_generated: true,
        identity_cert_id: identityCert.id
      });

      logger.info('Mobile config generated:', {
        sessionToken: session.sessionToken,
        udid: deviceInfo.udid
      });

      return {
        success: true,
        mobileConfig: mobileConfig.content,
        contentType: 'application/x-apple-aspen-config',
        filename: `${deviceInfo.serialNumber}_enrollment.mobileconfig`,
        nextStep: 'mdm_checkin'
      };
    } catch (error) {
      await session.recordAttempt(false, error.message);
      throw error;
    }
  }

  /**
   * Process certificate request (SCEP)
   */
  async processCertificateRequest(session, certRequest) {
    try {
      // Process SCEP certificate request
      const certificate = await certificateService.processSCEPRequest(certRequest, session.tenantId);

      await session.updateStep('certificate_request', {
        certificate_issued: true,
        certificate_id: certificate.id
      });

      return {
        success: true,
        certificate: certificate.pemData,
        nextStep: 'mdm_checkin'
      };
    } catch (error) {
      await session.recordAttempt(false, error.message);
      throw error;
    }
  }

  /**
   * Process MDM check-in
   */
  async processMDMCheckin(session, checkinData) {
    try {
      const deviceInfo = session.enrollmentData?.device_info;
      
      if (!deviceInfo) {
        throw new Error('Device information not available');
      }

      // Find device
      const device = await Device.findByUDID(deviceInfo.udid, session.tenantId);
      if (!device) {
        throw new Error('Device not found');
      }

      // Update device with MDM tokens
      await device.update({
        pushToken: checkinData.token,
        pushMagic: checkinData.pushMagic,
        unlockToken: checkinData.unlockToken,
        lastCheckin: new Date(),
        enrollmentStatus: 'Enrolled',
        enrollmentDate: new Date()
      });

      await session.updateStep('mdm_checkin', {
        mdm_enrolled: true,
        push_token_received: true
      });

      logger.info('MDM check-in processed:', {
        udid: deviceInfo.udid,
        sessionToken: session.sessionToken
      });

      return {
        success: true,
        device: device.toSafeJSON(),
        nextStep: 'complete'
      };
    } catch (error) {
      await session.recordAttempt(false, error.message);
      throw error;
    }
  }

  /**
   * Complete enrollment process
   */
  async completeEnrollment(session) {
    try {
      const deviceInfo = session.enrollmentData?.device_info;
      
      if (!deviceInfo) {
        throw new Error('Device information not available');
      }

      // Find device and update final status
      const device = await Device.findByUDID(deviceInfo.udid, session.tenantId);
      if (!device) {
        throw new Error('Device not found');
      }

      // Update enrollment profile usage
      const profile = await EnrollmentProfile.findByPk(session.profileId);
      if (profile) {
        await profile.incrementEnrollmentCount();
      }

      // Mark session as completed
      await session.recordAttempt(true);

      // Send webhook notification
      if (profile?.enrollmentWebhookUrl) {
        try {
          await webhookService.sendEnrollmentNotification(
            profile.enrollmentWebhookUrl,
            {
              event: 'enrollment_completed',
              device: device.toSafeJSON(),
              session: session.toSafeJSON(),
              tenantId: session.tenantId
            },
            profile.webhookSecret
          );
        } catch (webhookError) {
          logger.warn('Failed to send enrollment webhook:', webhookError);
        }
      }

      logger.info('Enrollment completed:', {
        udid: deviceInfo.udid,
        sessionToken: session.sessionToken,
        enrollmentMethod: session.enrollmentType
      });

      return {
        success: true,
        device: device.toSafeJSON(),
        enrollmentComplete: true,
        message: 'Device enrollment completed successfully'
      };
    } catch (error) {
      await session.recordAttempt(false, error.message);
      throw error;
    }
  }

  /**
   * Get enrollment status
   */
  async getEnrollmentStatus(sessionToken) {
    try {
      const session = await EnrollmentSession.findByToken(sessionToken);
      if (!session) {
        throw new Error('Enrollment session not found');
      }

      return {
        sessionToken: session.sessionToken,
        status: session.status,
        enrollmentType: session.enrollmentType,
        currentStep: session.currentStep,
        completedSteps: session.completedSteps || [],
        attemptCount: session.attemptCount,
        maxAttempts: session.maxAttempts,
        expiresAt: session.expiresAt,
        isExpired: session.isExpired(),
        canAttempt: session.canAttempt(),
        lastError: session.lastError,
        deviceInfo: session.enrollmentData?.device_info
      };
    } catch (error) {
      logger.error('Failed to get enrollment status:', error);
      throw error;
    }
  }

  /**
   * Cancel enrollment session
   */
  async cancelEnrollment(sessionToken) {
    try {
      const session = await EnrollmentSession.findByToken(sessionToken);
      if (!session) {
        throw new Error('Enrollment session not found');
      }

      session.status = 'Failed';
      session.lastError = 'Enrollment cancelled by user';
      await session.save();

      logger.info('Enrollment cancelled:', {
        sessionToken: session.sessionToken
      });

      return { success: true, message: 'Enrollment cancelled' };
    } catch (error) {
      logger.error('Failed to cancel enrollment:', error);
      throw error;
    }
  }

  /**
   * Clean up expired sessions
   */
  async cleanupExpiredSessions() {
    try {
      const count = await EnrollmentSession.cleanupExpired();
      logger.info(`Cleaned up ${count} expired enrollment sessions`);
      return count;
    } catch (error) {
      logger.error('Failed to cleanup expired sessions:', error);
      throw error;
    }
  }

  /**
   * Generate secure session token
   */
  generateSessionToken() {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Generate enrollment URL
   */
  generateEnrollmentUrl(sessionToken, type) {
    const baseUrl = process.env.MDM_SERVER_URL || 'https://localhost:3000';
    return `${baseUrl}/enroll/${type}?session=${sessionToken}`;
  }

  /**
   * Validate device attestation
   */
  async validateDeviceAttestation(attestationData, deviceInfo) {
    if (!this.requireDeviceAttestation) {
      return { valid: true };
    }

    // Implement device attestation validation logic
    // This would typically involve:
    // 1. Validating device certificate chain
    // 2. Checking device integrity
    // 3. Verifying hardware authenticity
    
    logger.info('Device attestation validation requested:', {
      udid: deviceInfo.udid,
      attestationLength: attestationData?.length || 0
    });

    // Placeholder implementation
    return { 
      valid: true,
      attestationVerified: !!attestationData 
    };
  }
}

module.exports = new EnrollmentService();