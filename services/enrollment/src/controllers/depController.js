const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const depService = require('../services/depService');
const Device = require('../models/Device');
const EnrollmentProfile = require('../models/EnrollmentProfile');
const logger = require('../utils/logger');
const { getTenantId } = require('../middleware/tenant');

const router = express.Router();

/**
 * GET /api/v1/dep/account
 * Get DEP account information
 */
router.get('/account', async (req, res) => {
  try {
    const accountInfo = await depService.getAccountInfo();

    res.json({
      success: true,
      data: accountInfo
    });
  } catch (error) {
    logger.error('Failed to get DEP account info:', error);
    res.status(500).json({
      error: 'Failed to get DEP account information',
      message: error.message
    });
  }
});

/**
 * POST /api/v1/dep/profiles
 * Create DEP enrollment profile
 */
router.post('/profiles',
  [
    body('name').notEmpty().withMessage('Profile name is required'),
    body('enrollmentUrl').isURL().withMessage('Valid enrollment URL is required'),
    body('allowPairing').optional().isBoolean(),
    body('isSupervised').optional().isBoolean(),
    body('isMandatory').optional().isBoolean(),
    body('supportPhone').optional().isString(),
    body('supportEmail').optional().isEmail(),
    body('skipSetupItems').optional().isArray(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation failed',
          details: errors.array()
        });
      }

      const tenantId = getTenantId(req);
      const profileData = req.body;

      const depProfile = await depService.createProfile(profileData, tenantId);

      // Create local enrollment profile record
      const enrollmentProfile = await EnrollmentProfile.create({
        name: profileData.name,
        profileType: 'DEP',
        tenantId,
        depConfiguration: {
          profile_uuid: depProfile.uuid,
          ...depProfile.configuration
        },
        isActive: true
      });

      logger.info('DEP profile created:', {
        profileUuid: depProfile.uuid,
        profileName: profileData.name,
        tenantId
      });

      res.status(201).json({
        success: true,
        data: {
          ...depProfile,
          localProfileId: enrollmentProfile.id
        }
      });
    } catch (error) {
      logger.error('Failed to create DEP profile:', error);
      res.status(500).json({
        error: 'Failed to create DEP profile',
        message: error.message
      });
    }
  }
);

/**
 * GET /api/v1/dep/profiles
 * List DEP profiles
 */
router.get('/profiles', async (req, res) => {
  try {
    const depProfiles = await depService.getProfiles();
    const tenantId = getTenantId(req);

    // Get local profile records
    const localProfiles = await EnrollmentProfile.findByTenant(tenantId, {
      where: { profileType: 'DEP' }
    });

    // Merge DEP and local profile data
    const profiles = depProfiles.map(depProfile => {
      const localProfile = localProfiles.find(lp => 
        lp.depConfiguration?.profile_uuid === depProfile.profile_uuid
      );

      return {
        ...depProfile,
        localProfileId: localProfile?.id,
        enrollmentCount: localProfile?.enrollmentCount || 0,
        lastUsed: localProfile?.lastUsed,
        isActive: localProfile?.isActive || false
      };
    });

    res.json({
      success: true,
      data: profiles
    });
  } catch (error) {
    logger.error('Failed to list DEP profiles:', error);
    res.status(500).json({
      error: 'Failed to list DEP profiles',
      message: error.message
    });
  }
});

/**
 * PUT /api/v1/dep/profiles/:profileUuid
 * Update DEP profile
 */
router.put('/profiles/:profileUuid',
  [
    param('profileUuid').isUUID().withMessage('Valid profile UUID is required'),
    body('name').optional().notEmpty(),
    body('enrollmentUrl').optional().isURL(),
    body('allowPairing').optional().isBoolean(),
    body('isSupervised').optional().isBoolean(),
    body('isMandatory').optional().isBoolean(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation failed',
          details: errors.array()
        });
      }

      const { profileUuid } = req.params;
      const profileData = req.body;
      const tenantId = getTenantId(req);

      const result = await depService.updateProfile(profileUuid, profileData);

      // Update local profile record
      const localProfile = await EnrollmentProfile.findOne({
        where: {
          tenantId,
          profileType: 'DEP',
          'depConfiguration.profile_uuid': profileUuid
        }
      });

      if (localProfile) {
        await localProfile.update({
          name: profileData.name || localProfile.name,
          depConfiguration: {
            ...localProfile.depConfiguration,
            ...profileData
          }
        });
      }

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      logger.error('Failed to update DEP profile:', error);
      res.status(500).json({
        error: 'Failed to update DEP profile',
        message: error.message
      });
    }
  }
);

/**
 * DELETE /api/v1/dep/profiles/:profileUuid
 * Delete DEP profile
 */
router.delete('/profiles/:profileUuid',
  [
    param('profileUuid').isUUID().withMessage('Valid profile UUID is required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation failed',
          details: errors.array()
        });
      }

      const { profileUuid } = req.params;
      const tenantId = getTenantId(req);

      await depService.deleteProfile(profileUuid);

      // Delete local profile record
      await EnrollmentProfile.destroy({
        where: {
          tenantId,
          profileType: 'DEP',
          'depConfiguration.profile_uuid': profileUuid
        }
      });

      res.json({
        success: true,
        message: 'DEP profile deleted successfully'
      });
    } catch (error) {
      logger.error('Failed to delete DEP profile:', error);
      res.status(500).json({
        error: 'Failed to delete DEP profile',
        message: error.message
      });
    }
  }
);

/**
 * POST /api/v1/dep/profiles/:profileUuid/assign
 * Assign devices to DEP profile
 */
router.post('/profiles/:profileUuid/assign',
  [
    param('profileUuid').isUUID().withMessage('Valid profile UUID is required'),
    body('serialNumbers').isArray().withMessage('Serial numbers array is required'),
    body('serialNumbers.*').notEmpty().withMessage('Each serial number must be non-empty'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation failed',
          details: errors.array()
        });
      }

      const { profileUuid } = req.params;
      const { serialNumbers } = req.body;
      const tenantId = getTenantId(req);

      const result = await depService.assignDevicesToProfile(profileUuid, serialNumbers);

      // Update local device records
      for (const serialNumber of serialNumbers) {
        const device = await Device.findBySerialNumber(serialNumber, tenantId);
        if (device) {
          const depProfile = device.depProfile || {};
          depProfile.profileUuid = profileUuid;
          depProfile.profileStatus = 'assigned';
          depProfile.assignTime = new Date().toISOString();
          
          await device.update({ depProfile });
        }
      }

      res.json({
        success: true,
        data: result,
        message: `${serialNumbers.length} devices assigned to profile`
      });
    } catch (error) {
      logger.error('Failed to assign devices to DEP profile:', error);
      res.status(500).json({
        error: 'Failed to assign devices to DEP profile',
        message: error.message
      });
    }
  }
);

/**
 * POST /api/v1/dep/profiles/:profileUuid/unassign
 * Remove devices from DEP profile
 */
router.post('/profiles/:profileUuid/unassign',
  [
    param('profileUuid').isUUID().withMessage('Valid profile UUID is required'),
    body('serialNumbers').isArray().withMessage('Serial numbers array is required'),
    body('serialNumbers.*').notEmpty().withMessage('Each serial number must be non-empty'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation failed',
          details: errors.array()
        });
      }

      const { profileUuid } = req.params;
      const { serialNumbers } = req.body;
      const tenantId = getTenantId(req);

      const result = await depService.removeDevicesFromProfile(profileUuid, serialNumbers);

      // Update local device records
      for (const serialNumber of serialNumbers) {
        const device = await Device.findBySerialNumber(serialNumber, tenantId);
        if (device) {
          const depProfile = device.depProfile || {};
          depProfile.profileUuid = null;
          depProfile.profileStatus = 'empty';
          
          await device.update({ depProfile });
        }
      }

      res.json({
        success: true,
        data: result,
        message: `${serialNumbers.length} devices removed from profile`
      });
    } catch (error) {
      logger.error('Failed to remove devices from DEP profile:', error);
      res.status(500).json({
        error: 'Failed to remove devices from DEP profile',
        message: error.message
      });
    }
  }
);

/**
 * GET /api/v1/dep/profiles/:profileUuid/devices
 * Get devices assigned to DEP profile
 */
router.get('/profiles/:profileUuid/devices',
  [
    param('profileUuid').isUUID().withMessage('Valid profile UUID is required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation failed',
          details: errors.array()
        });
      }

      const { profileUuid } = req.params;
      const tenantId = getTenantId(req);

      const depDevices = await depService.getProfileDevices(profileUuid);

      // Get local device records
      const localDevices = await Device.findByTenant(tenantId, {
        where: {
          'depProfile.profileUuid': profileUuid
        }
      });

      // Merge DEP and local device data
      const devices = Object.values(depDevices).map(depDevice => {
        const localDevice = localDevices.find(ld => 
          ld.serialNumber === depDevice.serial_number
        );

        return {
          ...depDevice,
          localDeviceId: localDevice?.id,
          enrollmentStatus: localDevice?.enrollmentStatus,
          lastCheckin: localDevice?.lastCheckin,
          enrollmentDate: localDevice?.enrollmentDate
        };
      });

      res.json({
        success: true,
        data: devices
      });
    } catch (error) {
      logger.error('Failed to get profile devices:', error);
      res.status(500).json({
        error: 'Failed to get profile devices',
        message: error.message
      });
    }
  }
);

/**
 * POST /api/v1/dep/sync
 * Sync devices from DEP
 */
router.post('/sync',
  [
    body('cursor').optional().isString(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          error: 'Validation failed',
          details: errors.array()
        });
      }

      const tenantId = getTenantId(req);
      const { cursor } = req.body;

      const result = await depService.syncDevices(tenantId, cursor);

      res.json({
        success: true,
        data: {
          syncedDevices: result.devices.length,
          totalDevices: result.devices.length,
          hasMore: result.hasMore,
          cursor: result.cursor,
          devices: result.devices.map(device => device.toSafeJSON())
        }
      });
    } catch (error) {
      logger.error('Failed to sync DEP devices:', error);
      res.status(500).json({
        error: 'Failed to sync DEP devices',
        message: error.message
      });
    }
  }
);

/**
 * POST /api/v1/dep/validate-config
 * Validate DEP configuration
 */
router.post('/validate-config', async (req, res) => {
  try {
    const isValid = depService.validateConfiguration();

    res.json({
      success: true,
      data: {
        valid: isValid,
        mockMode: process.env.MOCK_APPLE_DEP === 'true',
        message: isValid ? 'DEP configuration is valid' : 'DEP configuration is invalid'
      }
    });
  } catch (error) {
    logger.error('DEP configuration validation failed:', error);
    res.status(500).json({
      success: false,
      error: 'DEP configuration validation failed',
      message: error.message
    });
  }
});

module.exports = router;