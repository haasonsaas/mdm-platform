const axios = require('axios');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const Device = require('../models/Device');
const EnrollmentProfile = require('../models/EnrollmentProfile');

class DEPService {
  constructor() {
    this.baseURL = process.env.APPLE_DEP_BASE_URL || 'https://mdmenrollment.apple.com';
    this.serverToken = process.env.APPLE_DEP_SERVER_TOKEN;
    this.consumerKey = process.env.APPLE_DEP_CONSUMER_KEY;
    this.consumerSecret = process.env.APPLE_DEP_CONSUMER_SECRET;
    this.accessToken = process.env.APPLE_DEP_ACCESS_TOKEN;
    this.accessSecret = process.env.APPLE_DEP_ACCESS_SECRET;
    this.mockMode = process.env.MOCK_APPLE_DEP === 'true';
  }

  /**
   * Generate OAuth 1.0a signature for Apple DEP API
   */
  generateOAuthSignature(method, url, params) {
    const timestamp = Math.floor(Date.now() / 1000);
    const nonce = crypto.randomBytes(32).toString('hex');

    const oauthParams = {
      oauth_consumer_key: this.consumerKey,
      oauth_nonce: nonce,
      oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: timestamp,
      oauth_token: this.accessToken,
      oauth_version: '1.0'
    };

    // Combine OAuth params with request params
    const allParams = { ...oauthParams, ...params };

    // Create parameter string
    const paramString = Object.keys(allParams)
      .sort()
      .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(allParams[key])}`)
      .join('&');

    // Create signature base string
    const baseString = `${method.toUpperCase()}&${encodeURIComponent(url)}&${encodeURIComponent(paramString)}`;

    // Create signing key
    const signingKey = `${encodeURIComponent(this.consumerSecret)}&${encodeURIComponent(this.accessSecret)}`;

    // Generate signature
    const signature = crypto.createHmac('sha1', signingKey).update(baseString).digest('base64');

    return {
      ...oauthParams,
      oauth_signature: signature
    };
  }

  /**
   * Make authenticated request to Apple DEP API
   */
  async makeDepRequest(endpoint, method = 'GET', data = null) {
    if (this.mockMode) {
      return this.makeMockDepRequest(endpoint, method, data);
    }

    try {
      const url = `${this.baseURL}${endpoint}`;
      const oauthParams = this.generateOAuthSignature(method, url, data || {});

      // Create Authorization header
      const authHeader = 'OAuth ' + Object.keys(oauthParams)
        .map(key => `${key}="${encodeURIComponent(oauthParams[key])}"`)
        .join(', ');

      const config = {
        method,
        url,
        headers: {
          'Authorization': authHeader,
          'Content-Type': 'application/json',
          'X-Server-Protocol-Version': '3'
        }
      };

      if (data && (method === 'POST' || method === 'PUT')) {
        config.data = data;
      }

      const response = await axios(config);
      return response.data;
    } catch (error) {
      logger.error('DEP API request failed:', error.response?.data || error.message);
      throw new Error(`DEP API request failed: ${error.response?.data?.message || error.message}`);
    }
  }

  /**
   * Mock DEP API responses for development/testing
   */
  async makeMockDepRequest(endpoint, method, data) {
    logger.warn('Using mock DEP API responses');
    
    if (endpoint === '/session') {
      return {
        auth_session_token: 'mock-session-token-' + Date.now()
      };
    }

    if (endpoint === '/account') {
      return {
        server_name: 'Mock DEP Server',
        server_uuid: 'mock-server-uuid',
        admin_id: 'mock-admin@company.com',
        org_name: 'Mock Organization'
      };
    }

    if (endpoint === '/profile') {
      if (method === 'POST') {
        return {
          profile_uuid: uuidv4(),
          profile_name: data.profile_name,
          url: data.url,
          is_mdm_removable: data.is_mdm_removable
        };
      }
      
      return {
        profiles: [{
          profile_uuid: 'mock-profile-uuid',
          profile_name: 'Mock Profile',
          url: 'https://mock-mdm.company.com/enroll',
          is_mdm_removable: false
        }]
      };
    }

    if (endpoint.startsWith('/profile/')) {
      return {
        profile_uuid: 'mock-profile-uuid',
        devices: {}
      };
    }

    if (endpoint === '/device' || endpoint.startsWith('/devices')) {
      return {
        devices: [{
          serial_number: 'MOCK123456789',
          model: 'iPhone14,2',
          description: 'iPhone 13 Pro',
          color: 'Space Gray',
          asset_tag: 'ASSET-001',
          profile_status: 'empty',
          profile_uuid: null,
          profile_assign_time: null,
          push_push_time: null,
          device_assigned_date: '2023-01-01T00:00:00Z',
          device_assigned_by: 'mock-admin@company.com'
        }]
      };
    }

    return { success: true };
  }

  /**
   * Create DEP enrollment profile
   */
  async createProfile(profileData, tenantId = 'default') {
    try {
      const profile = {
        profile_name: profileData.name,
        url: profileData.enrollmentUrl,
        allow_pairing: profileData.allowPairing || false,
        is_supervised: profileData.isSupervised || true,
        is_multi_user: profileData.isMultiUser || false,
        is_mandatory: profileData.isMandatory || true,
        await_device_configured: profileData.awaitDeviceConfigured || true,
        is_mdm_removable: profileData.isMdmRemovable || false,
        support_phone_number: profileData.supportPhone,
        support_email_address: profileData.supportEmail,
        org_magic: profileData.orgMagic || `${tenantId}-${Date.now()}`,
        anchor_certs: profileData.anchorCerts || [],
        supervising_host_certs: profileData.supervisingHostCerts || [],
        skip_setup_items: profileData.skipSetupItems || [
          'Passcode', 'Biometric', 'Payment', 'Zoom', 'Restore',
          'SIMSetup', 'Android', 'AppleID', 'Terms', 'Siri',
          'DisplayTone', 'ScreenTime', 'SoftwareUpdate'
        ]
      };

      const response = await this.makeDepRequest('/profile', 'POST', profile);
      
      logger.info('DEP profile created:', {
        profileUuid: response.profile_uuid,
        profileName: profile.profile_name,
        tenantId
      });

      return {
        uuid: response.profile_uuid,
        name: response.profile_name,
        url: response.url,
        configuration: profile
      };
    } catch (error) {
      logger.error('Failed to create DEP profile:', error);
      throw error;
    }
  }

  /**
   * Update DEP enrollment profile
   */
  async updateProfile(profileUuid, profileData) {
    try {
      const response = await this.makeDepRequest(`/profile/${profileUuid}`, 'PUT', profileData);
      logger.info('DEP profile updated:', { profileUuid });
      return response;
    } catch (error) {
      logger.error('Failed to update DEP profile:', error);
      throw error;
    }
  }

  /**
   * Delete DEP enrollment profile
   */
  async deleteProfile(profileUuid) {
    try {
      await this.makeDepRequest(`/profile/${profileUuid}`, 'DELETE');
      logger.info('DEP profile deleted:', { profileUuid });
      return { success: true };
    } catch (error) {
      logger.error('Failed to delete DEP profile:', error);
      throw error;
    }
  }

  /**
   * Get all DEP profiles
   */
  async getProfiles() {
    try {
      const response = await this.makeDepRequest('/profile');
      return response.profiles || [];
    } catch (error) {
      logger.error('Failed to get DEP profiles:', error);
      throw error;
    }
  }

  /**
   * Assign devices to DEP profile
   */
  async assignDevicesToProfile(profileUuid, serialNumbers) {
    try {
      const data = {
        profile_uuid: profileUuid,
        devices: serialNumbers
      };

      const response = await this.makeDepRequest(`/profile/${profileUuid}/devices`, 'PUT', data);
      
      logger.info('Devices assigned to DEP profile:', {
        profileUuid,
        deviceCount: serialNumbers.length
      });

      return response;
    } catch (error) {
      logger.error('Failed to assign devices to DEP profile:', error);
      throw error;
    }
  }

  /**
   * Remove devices from DEP profile
   */
  async removeDevicesFromProfile(profileUuid, serialNumbers) {
    try {
      const data = {
        devices: serialNumbers
      };

      const response = await this.makeDepRequest(`/profile/${profileUuid}/devices`, 'DELETE', data);
      
      logger.info('Devices removed from DEP profile:', {
        profileUuid,
        deviceCount: serialNumbers.length
      });

      return response;
    } catch (error) {
      logger.error('Failed to remove devices from DEP profile:', error);
      throw error;
    }
  }

  /**
   * Get devices assigned to a profile
   */
  async getProfileDevices(profileUuid) {
    try {
      const response = await this.makeDepRequest(`/profile/${profileUuid}/devices`);
      return response.devices || {};
    } catch (error) {
      logger.error('Failed to get profile devices:', error);
      throw error;
    }
  }

  /**
   * Sync devices from DEP
   */
  async syncDevices(tenantId = 'default', cursor = null) {
    try {
      let endpoint = '/device';
      if (cursor) {
        endpoint += `?cursor=${cursor}`;
      }

      const response = await this.makeDepRequest(endpoint);
      const devices = response.devices || [];
      
      const syncedDevices = [];
      
      for (const depDevice of devices) {
        try {
          // Check if device already exists
          let device = await Device.findBySerialNumber(depDevice.serial_number, tenantId);
          
          if (!device) {
            // Create new device
            device = await Device.create({
              serialNumber: depDevice.serial_number,
              model: depDevice.model,
              deviceName: depDevice.description,
              deviceType: this.mapModelToDeviceType(depDevice.model),
              enrollmentMethod: 'DEP',
              enrollmentStatus: 'Pending',
              tenantId,
              depProfile: {
                profileUuid: depDevice.profile_uuid,
                profileStatus: depDevice.profile_status,
                assignTime: depDevice.profile_assign_time,
                pushTime: depDevice.push_push_time,
                assignedDate: depDevice.device_assigned_date,
                assignedBy: depDevice.device_assigned_by,
                assetTag: depDevice.asset_tag,
                color: depDevice.color
              }
            });
          } else {
            // Update existing device
            device.depProfile = {
              ...device.depProfile,
              profileUuid: depDevice.profile_uuid,
              profileStatus: depDevice.profile_status,
              assignTime: depDevice.profile_assign_time,
              pushTime: depDevice.push_push_time,
              assetTag: depDevice.asset_tag,
              color: depDevice.color
            };
            await device.save();
          }
          
          syncedDevices.push(device);
        } catch (deviceError) {
          logger.error('Failed to sync device:', {
            serialNumber: depDevice.serial_number,
            error: deviceError.message
          });
        }
      }

      logger.info('DEP device sync completed:', {
        tenantId,
        syncedCount: syncedDevices.length,
        totalDevices: devices.length,
        hasMore: !!response.more_to_follow,
        cursor: response.cursor
      });

      return {
        devices: syncedDevices,
        hasMore: !!response.more_to_follow,
        cursor: response.cursor
      };
    } catch (error) {
      logger.error('Failed to sync DEP devices:', error);
      throw error;
    }
  }

  /**
   * Get DEP account information
   */
  async getAccountInfo() {
    try {
      const response = await this.makeDepRequest('/account');
      return response;
    } catch (error) {
      logger.error('Failed to get DEP account info:', error);
      throw error;
    }
  }

  /**
   * Map Apple model to device type
   */
  mapModelToDeviceType(model) {
    if (!model) return 'Unknown';
    
    if (model.includes('iPhone')) return 'iPhone';
    if (model.includes('iPad')) return 'iPad';
    if (model.includes('iPod')) return 'iPod';
    if (model.includes('Mac') || model.includes('iMac') || model.includes('MacBook')) return 'Mac';
    if (model.includes('AppleTV')) return 'AppleTV';
    if (model.includes('Watch')) return 'AppleWatch';
    
    return 'Unknown';
  }

  /**
   * Validate DEP configuration
   */
  validateConfiguration() {
    const required = [
      'APPLE_DEP_SERVER_TOKEN',
      'APPLE_DEP_CONSUMER_KEY', 
      'APPLE_DEP_CONSUMER_SECRET',
      'APPLE_DEP_ACCESS_TOKEN',
      'APPLE_DEP_ACCESS_SECRET'
    ];

    const missing = required.filter(key => !process.env[key]);
    
    if (missing.length > 0 && !this.mockMode) {
      throw new Error(`Missing required DEP configuration: ${missing.join(', ')}`);
    }

    return true;
  }
}

module.exports = new DEPService();