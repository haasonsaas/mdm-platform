const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const Device = require('../models/Device');
const EnrollmentSession = require('../models/EnrollmentSession');
const logger = require('../utils/logger');
const { getTenantId } = require('../middleware/tenant');
const { errorResponses } = require('../middleware/errorHandler');

const router = express.Router();

/**
 * GET /api/v1/devices
 * List devices for tenant with filtering and pagination
 */
router.get('/',
  [
    query('status').optional().isIn(['Pending', 'InProgress', 'Enrolled', 'Failed', 'Unenrolled']),
    query('enrollmentMethod').optional().isIn(['DEP', 'Manual', 'UserInitiated']),
    query('deviceType').optional().isIn(['iPhone', 'iPad', 'iPod', 'Mac', 'AppleTV', 'AppleWatch']),
    query('platform').optional().isIn(['iOS', 'iPadOS', 'macOS', 'tvOS', 'watchOS']),
    query('search').optional().isString(),
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('offset').optional().isInt({ min: 0 }).toInt(),
    query('sortBy').optional().isIn(['deviceName', 'serialNumber', 'enrollmentDate', 'lastCheckin', 'createdAt']),
    query('sortOrder').optional().isIn(['ASC', 'DESC']),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const {
        status,
        enrollmentMethod,
        deviceType,
        platform,
        search,
        limit = 20,
        offset = 0,
        sortBy = 'createdAt',
        sortOrder = 'DESC'
      } = req.query;

      // Build where clause
      const where = { tenantId };
      
      if (status) where.enrollmentStatus = status;
      if (enrollmentMethod) where.enrollmentMethod = enrollmentMethod;
      if (deviceType) where.deviceType = deviceType;
      if (platform) where.platform = platform;

      // Add search functionality
      if (search) {
        const { Op } = require('sequelize');
        where[Op.or] = [
          { deviceName: { [Op.like]: `%${search}%` } },
          { serialNumber: { [Op.like]: `%${search}%` } },
          { udid: { [Op.like]: `%${search}%` } },
          { model: { [Op.like]: `%${search}%` } }
        ];
      }

      // Get devices with pagination
      const { count, rows: devices } = await Device.findAndCountAll({
        where,
        limit,
        offset,
        order: [[sortBy, sortOrder]],
        attributes: { exclude: ['pushToken', 'pushMagic', 'unlockToken'] }
      });

      // Calculate pagination info
      const totalPages = Math.ceil(count / limit);
      const currentPage = Math.floor(offset / limit) + 1;

      res.json({
        success: true,
        data: {
          devices: devices.map(device => device.toSafeJSON()),
          pagination: {
            total: count,
            limit,
            offset,
            currentPage,
            totalPages,
            hasNext: offset + limit < count,
            hasPrev: offset > 0
          }
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/devices/:id
 * Get device details by ID
 */
router.get('/:id',
  [
    param('id').isUUID().withMessage('Valid device ID is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { id } = req.params;

      const device = await Device.findOne({
        where: { id, tenantId },
        include: [
          {
            model: EnrollmentSession,
            as: 'enrollmentSessions',
            order: [['createdAt', 'DESC']],
            limit: 10
          }
        ]
      });

      if (!device) {
        throw errorResponses.notFound('Device not found');
      }

      res.json({
        success: true,
        data: {
          device: device.toSafeJSON(),
          enrollmentHistory: device.enrollmentSessions?.map(session => 
            session.toSafeJSON()
          ) || []
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/devices/udid/:udid
 * Get device by UDID
 */
router.get('/udid/:udid',
  [
    param('udid').isLength({ min: 40, max: 40 }).withMessage('Valid UDID is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { udid } = req.params;

      const device = await Device.findByUDID(udid, tenantId);

      if (!device) {
        throw errorResponses.notFound('Device not found');
      }

      res.json({
        success: true,
        data: device.toSafeJSON()
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/devices/serial/:serialNumber
 * Get device by serial number
 */
router.get('/serial/:serialNumber',
  [
    param('serialNumber').notEmpty().withMessage('Serial number is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { serialNumber } = req.params;

      const device = await Device.findBySerialNumber(serialNumber, tenantId);

      if (!device) {
        throw errorResponses.notFound('Device not found');
      }

      res.json({
        success: true,
        data: device.toSafeJSON()
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PUT /api/v1/devices/:id
 * Update device information
 */
router.put('/:id',
  [
    param('id').isUUID().withMessage('Valid device ID is required'),
    body('deviceName').optional().isString().trim(),
    body('assignedUser').optional().isString().trim(),
    body('organizationUnit').optional().isString().trim(),
    body('tags').optional().isArray(),
    body('isLost').optional().isBoolean(),
    body('notes').optional().isString(),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { id } = req.params;

      const device = await Device.findOne({
        where: { id, tenantId }
      });

      if (!device) {
        throw errorResponses.notFound('Device not found');
      }

      // Update allowed fields
      const allowedFields = [
        'deviceName', 'assignedUser', 'organizationUnit', 
        'tags', 'isLost', 'notes'
      ];
      
      const updateData = {};
      allowedFields.forEach(field => {
        if (req.body[field] !== undefined) {
          updateData[field] = req.body[field];
        }
      });

      await device.update(updateData);

      logger.info('Device updated:', {
        deviceId: device.id,
        udid: device.udid,
        updatedFields: Object.keys(updateData),
        userId: req.user?.id,
        tenantId
      });

      res.json({
        success: true,
        data: device.toSafeJSON(),
        message: 'Device updated successfully'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * DELETE /api/v1/devices/:id
 * Remove device from management
 */
router.delete('/:id',
  [
    param('id').isUUID().withMessage('Valid device ID is required'),
    body('reason').optional().isString().trim(),
    body('force').optional().isBoolean(),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { id } = req.params;
      const { reason, force = false } = req.body;

      const device = await Device.findOne({
        where: { id, tenantId }
      });

      if (!device) {
        throw errorResponses.notFound('Device not found');
      }

      // Check if device is enrolled and force flag is required
      if (device.enrollmentStatus === 'Enrolled' && !force) {
        throw errorResponses.badRequest(
          'Cannot remove enrolled device without force flag. Device must be unenrolled first or use force=true.'
        );
      }

      // Log device removal
      logger.security.suspiciousActivity('Device removed', {
        deviceId: device.id,
        udid: device.udid,
        serialNumber: device.serialNumber,
        enrollmentStatus: device.enrollmentStatus,
        reason: reason || 'No reason provided',
        force,
        userId: req.user?.id,
        tenantId
      });

      // Remove device
      await device.destroy();

      res.json({
        success: true,
        message: 'Device removed successfully',
        data: {
          deviceId: id,
          reason: reason || 'No reason provided'
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/devices/:id/wipe
 * Initiate device wipe
 */
router.post('/:id/wipe',
  [
    param('id').isUUID().withMessage('Valid device ID is required'),
    body('reason').notEmpty().withMessage('Wipe reason is required'),
    body('preserveDataPlan').optional().isBoolean(),
    body('disallowProximitySetup').optional().isBoolean(),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { id } = req.params;
      const { reason, preserveDataPlan = false, disallowProximitySetup = false } = req.body;

      const device = await Device.findOne({
        where: { id, tenantId }
      });

      if (!device) {
        throw errorResponses.notFound('Device not found');
      }

      if (device.enrollmentStatus !== 'Enrolled') {
        throw errorResponses.badRequest('Device must be enrolled to initiate wipe');
      }

      // In a real implementation, you would send an MDM command to wipe the device
      // For now, we'll just update the device status
      
      await device.update({
        isWiped: true,
        enrollmentStatus: 'Unenrolled'
      });

      logger.security.suspiciousActivity('Device wipe initiated', {
        deviceId: device.id,
        udid: device.udid,
        serialNumber: device.serialNumber,
        reason,
        preserveDataPlan,
        disallowProximitySetup,
        userId: req.user?.id,
        tenantId
      });

      res.json({
        success: true,
        message: 'Device wipe initiated',
        data: {
          deviceId: id,
          reason,
          timestamp: new Date().toISOString()
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/devices/:id/lock
 * Lock device
 */
router.post('/:id/lock',
  [
    param('id').isUUID().withMessage('Valid device ID is required'),
    body('message').optional().isString().trim(),
    body('phoneNumber').optional().isString().trim(),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { id } = req.params;
      const { message, phoneNumber } = req.body;

      const device = await Device.findOne({
        where: { id, tenantId }
      });

      if (!device) {
        throw errorResponses.notFound('Device not found');
      }

      if (device.enrollmentStatus !== 'Enrolled') {
        throw errorResponses.badRequest('Device must be enrolled to lock');
      }

      // In a real implementation, you would send an MDM command to lock the device
      
      logger.info('Device lock initiated:', {
        deviceId: device.id,
        udid: device.udid,
        message: message || 'No message',
        phoneNumber: phoneNumber || 'No phone number',
        userId: req.user?.id,
        tenantId
      });

      res.json({
        success: true,
        message: 'Device lock initiated',
        data: {
          deviceId: id,
          lockMessage: message,
          phoneNumber,
          timestamp: new Date().toISOString()
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/devices/stats
 * Get device statistics for tenant
 */
router.get('/stats', async (req, res, next) => {
  try {
    const tenantId = getTenantId(req);
    
    const [
      totalDevices,
      enrolledDevices,
      pendingDevices,
      failedDevices,
      unenrolledDevices,
      devicesByType,
      devicesByPlatform,
      recentEnrollments
    ] = await Promise.all([
      Device.count({ where: { tenantId } }),
      Device.count({ where: { tenantId, enrollmentStatus: 'Enrolled' } }),
      Device.count({ where: { tenantId, enrollmentStatus: 'Pending' } }),
      Device.count({ where: { tenantId, enrollmentStatus: 'Failed' } }),
      Device.count({ where: { tenantId, enrollmentStatus: 'Unenrolled' } }),
      
      // Device count by type
      Device.findAll({
        where: { tenantId },
        attributes: [
          'deviceType',
          [Device.sequelize.fn('COUNT', '*'), 'count']
        ],
        group: ['deviceType']
      }),
      
      // Device count by platform
      Device.findAll({
        where: { tenantId },
        attributes: [
          'platform',
          [Device.sequelize.fn('COUNT', '*'), 'count']
        ],
        group: ['platform']
      }),
      
      // Recent enrollments (last 30 days)
      Device.count({
        where: {
          tenantId,
          enrollmentDate: {
            [Device.sequelize.Op.gte]: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
          }
        }
      })
    ]);

    const stats = {
      overview: {
        total: totalDevices,
        enrolled: enrolledDevices,
        pending: pendingDevices,
        failed: failedDevices,
        unenrolled: unenrolledDevices,
        enrollmentRate: totalDevices > 0 ? (enrolledDevices / totalDevices * 100).toFixed(1) : 0
      },
      byType: devicesByType.reduce((acc, item) => {
        acc[item.deviceType] = parseInt(item.dataValues.count);
        return acc;
      }, {}),
      byPlatform: devicesByPlatform.reduce((acc, item) => {
        if (item.platform) {
          acc[item.platform] = parseInt(item.dataValues.count);
        }
        return acc;
      }, {}),
      trends: {
        recentEnrollments30Days: recentEnrollments
      }
    };

    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;