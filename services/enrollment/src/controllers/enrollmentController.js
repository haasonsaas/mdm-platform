const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const rateLimit = require('express-rate-limit');
const enrollmentService = require('../services/enrollmentService');
const depService = require('../services/depService');
const Device = require('../models/Device');
const EnrollmentProfile = require('../models/EnrollmentProfile');
const EnrollmentSession = require('../models/EnrollmentSession');
const logger = require('../utils/logger');
const { getTenantId } = require('../middleware/tenant');

const router = express.Router();

// Rate limiting for enrollment endpoints
const enrollmentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each IP to 10 enrollment attempts per windowMs
  message: {
    error: 'Too many enrollment attempts from this IP, please try again later.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * POST /api/v1/enrollment/dep/initiate
 * Initiate DEP enrollment for a device
 */
router.post('/dep/initiate',
  enrollmentLimiter,
  [
    body('serialNumber').notEmpty().withMessage('Serial number is required'),
    body('deviceName').optional().isString(),
    body('model').optional().isString(),
    body('deviceType').optional().isIn(['iPhone', 'iPad', 'iPod', 'Mac', 'AppleTV', 'AppleWatch']),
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
      const deviceInfo = req.body;

      const result = await enrollmentService.initiateDEPEnrollment(deviceInfo, tenantId);

      logger.info('DEP enrollment initiated:', {
        serialNumber: deviceInfo.serialNumber,
        tenantId,
        sessionToken: result.sessionToken
      });

      res.status(201).json({
        success: true,
        data: result
      });
    } catch (error) {
      logger.error('DEP enrollment initiation failed:', error);
      res.status(500).json({
        error: 'Failed to initiate DEP enrollment',
        message: error.message
      });
    }
  }
);

/**
 * POST /api/v1/enrollment/manual/initiate
 * Initiate manual enrollment
 */
router.post('/manual/initiate',
  enrollmentLimiter,
  [
    body('email').isEmail().withMessage('Valid email is required'),
    body('profileId').optional().isUUID().withMessage('Profile ID must be a valid UUID'),
    body('authenticated').optional().isBoolean(),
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
      const userInfo = req.body;

      const result = await enrollmentService.initiateManualEnrollment(userInfo, tenantId, userInfo.profileId);

      logger.info('Manual enrollment initiated:', {
        email: userInfo.email,
        tenantId,
        sessionToken: result.sessionToken
      });

      res.status(201).json({
        success: true,
        data: result
      });
    } catch (error) {
      logger.error('Manual enrollment initiation failed:', error);
      res.status(500).json({
        error: 'Failed to initiate manual enrollment',
        message: error.message
      });
    }
  }
);

/**
 * POST /api/v1/enrollment/step
 * Process enrollment step
 */
router.post('/step',
  enrollmentLimiter,
  [
    body('sessionToken').notEmpty().withMessage('Session token is required'),
    body('step').isIn(['device_info', 'generate_config', 'certificate_request', 'mdm_checkin', 'complete'])
      .withMessage('Invalid enrollment step'),
    body('data').optional().isObject(),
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

      const { sessionToken, step, data } = req.body;

      const result = await enrollmentService.processEnrollmentStep(sessionToken, step, data);

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      logger.error('Enrollment step processing failed:', error);
      res.status(400).json({
        error: 'Failed to process enrollment step',
        message: error.message
      });
    }
  }
);

/**
 * GET /api/v1/enrollment/status/:sessionToken
 * Get enrollment status
 */
router.get('/status/:sessionToken',
  [
    param('sessionToken').notEmpty().withMessage('Session token is required'),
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

      const { sessionToken } = req.params;

      const status = await enrollmentService.getEnrollmentStatus(sessionToken);

      res.json({
        success: true,
        data: status
      });
    } catch (error) {
      logger.error('Failed to get enrollment status:', error);
      res.status(404).json({
        error: 'Failed to get enrollment status',
        message: error.message
      });
    }
  }
);

/**
 * DELETE /api/v1/enrollment/:sessionToken
 * Cancel enrollment
 */
router.delete('/:sessionToken',
  [
    param('sessionToken').notEmpty().withMessage('Session token is required'),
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

      const { sessionToken } = req.params;

      const result = await enrollmentService.cancelEnrollment(sessionToken);

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      logger.error('Failed to cancel enrollment:', error);
      res.status(400).json({
        error: 'Failed to cancel enrollment',
        message: error.message
      });
    }
  }
);

/**
 * GET /api/v1/enrollment/sessions
 * List enrollment sessions for tenant
 */
router.get('/sessions',
  [
    query('status').optional().isIn(['Initiated', 'InProgress', 'PendingUserAction', 'Completed', 'Failed', 'Expired']),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('offset').optional().isInt({ min: 0 }).toInt(),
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
      const { status, limit = 20, offset = 0 } = req.query;

      const where = {};
      if (status) where.status = status;

      const sessions = await EnrollmentSession.findByTenant(tenantId, {
        where,
        limit,
        offset,
        order: [['createdAt', 'DESC']]
      });

      const total = await EnrollmentSession.count({
        where: { tenantId, ...where }
      });

      res.json({
        success: true,
        data: {
          sessions: sessions.map(session => session.toSafeJSON()),
          pagination: {
            total,
            limit,
            offset,
            hasMore: offset + limit < total
          }
        }
      });
    } catch (error) {
      logger.error('Failed to list enrollment sessions:', error);
      res.status(500).json({
        error: 'Failed to list enrollment sessions',
        message: error.message
      });
    }
  }
);

/**
 * PUBLIC ENDPOINTS (No authentication required)
 */

/**
 * GET /enroll/dep
 * DEP enrollment landing page
 */
router.get('/dep', async (req, res) => {
  try {
    const { session } = req.query;
    
    if (!session) {
      return res.status(400).json({
        error: 'Session token required'
      });
    }

    const enrollmentSession = await EnrollmentSession.findByToken(session);
    if (!enrollmentSession || !enrollmentSession.isActive()) {
      return res.status(404).json({
        error: 'Invalid or expired enrollment session'
      });
    }

    // Return enrollment page or redirect to mobile config
    res.json({
      success: true,
      enrollmentType: 'DEP',
      sessionToken: session,
      nextStep: 'device_info',
      message: 'Please provide device information to continue enrollment'
    });
  } catch (error) {
    logger.error('DEP enrollment page error:', error);
    res.status(500).json({
      error: 'Enrollment service unavailable'
    });
  }
});

/**
 * GET /enroll/manual
 * Manual enrollment landing page
 */
router.get('/manual', async (req, res) => {
  try {
    const { session } = req.query;
    
    if (!session) {
      return res.status(400).json({
        error: 'Session token required'
      });
    }

    const enrollmentSession = await EnrollmentSession.findByToken(session);
    if (!enrollmentSession || !enrollmentSession.isActive()) {
      return res.status(404).json({
        error: 'Invalid or expired enrollment session'
      });
    }

    res.json({
      success: true,
      enrollmentType: 'Manual',
      sessionToken: session,
      nextStep: 'device_info',
      message: 'Please install the configuration profile on your device'
    });
  } catch (error) {
    logger.error('Manual enrollment page error:', error);
    res.status(500).json({
      error: 'Enrollment service unavailable'
    });
  }
});

/**
 * GET /enroll/config/:sessionToken
 * Download mobile configuration profile
 */
router.get('/config/:sessionToken', async (req, res) => {
  try {
    const { sessionToken } = req.params;

    const result = await enrollmentService.processEnrollmentStep(sessionToken, 'generate_config');

    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.send(result.mobileConfig);
  } catch (error) {
    logger.error('Mobile config download error:', error);
    res.status(400).json({
      error: 'Failed to generate mobile configuration',
      message: error.message
    });
  }
});

/**
 * POST /enroll/device-info
 * Submit device information (public endpoint for devices)
 */
router.post('/device-info',
  enrollmentLimiter,
  [
    body('sessionToken').notEmpty().withMessage('Session token is required'),
    body('udid').isLength({ min: 40, max: 40 }).withMessage('Valid UDID is required'),
    body('serialNumber').notEmpty().withMessage('Serial number is required'),
    body('deviceName').optional().isString(),
    body('model').optional().isString(),
    body('osVersion').optional().isString(),
    body('platform').optional().isIn(['iOS', 'iPadOS', 'macOS', 'tvOS', 'watchOS']),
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

      const { sessionToken, ...deviceInfo } = req.body;

      const result = await enrollmentService.processEnrollmentStep(sessionToken, 'device_info', deviceInfo);

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      logger.error('Device info submission error:', error);
      res.status(400).json({
        error: 'Failed to process device information',
        message: error.message
      });
    }
  }
);

/**
 * POST /enroll/mdm-checkin
 * MDM check-in endpoint (public endpoint for devices)
 */
router.post('/mdm-checkin',
  [
    body('sessionToken').notEmpty().withMessage('Session token is required'),
    body('token').notEmpty().withMessage('Push token is required'),
    body('pushMagic').notEmpty().withMessage('Push magic is required'),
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

      const { sessionToken, ...checkinData } = req.body;

      const result = await enrollmentService.processEnrollmentStep(sessionToken, 'mdm_checkin', checkinData);

      res.json({
        success: true,
        data: result
      });
    } catch (error) {
      logger.error('MDM check-in error:', error);
      res.status(400).json({
        error: 'Failed to process MDM check-in',
        message: error.message
      });
    }
  }
);

/**
 * POST /api/v1/enrollment/cleanup
 * Clean up expired enrollment sessions
 */
router.post('/cleanup', async (req, res) => {
  try {
    const count = await enrollmentService.cleanupExpiredSessions();

    res.json({
      success: true,
      data: {
        cleanedUp: count,
        message: `Cleaned up ${count} expired enrollment sessions`
      }
    });
  } catch (error) {
    logger.error('Failed to cleanup expired sessions:', error);
    res.status(500).json({
      error: 'Failed to cleanup expired sessions',
      message: error.message
    });
  }
});

module.exports = router;