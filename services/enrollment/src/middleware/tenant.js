const logger = require('../utils/logger');

/**
 * Extract tenant ID from request
 */
const getTenantId = (req) => {
  // Priority order for tenant ID sources:
  // 1. User's tenant (from authentication)
  // 2. X-Tenant-ID header
  // 3. Query parameter
  // 4. Request body
  // 5. URL parameter
  // 6. Default tenant

  if (req.user && req.user.tenantId) {
    return req.user.tenantId;
  }

  if (req.headers['x-tenant-id']) {
    return req.headers['x-tenant-id'];
  }

  if (req.query.tenantId) {
    return req.query.tenantId;
  }

  if (req.body && req.body.tenantId) {
    return req.body.tenantId;
  }

  if (req.params.tenantId) {
    return req.params.tenantId;
  }

  return process.env.DEFAULT_TENANT_ID || 'default';
};

/**
 * Tenant isolation middleware
 */
const tenantMiddleware = (req, res, next) => {
  try {
    const tenantId = getTenantId(req);
    
    // Validate tenant ID format
    if (!isValidTenantId(tenantId)) {
      return res.status(400).json({
        error: 'Invalid tenant ID',
        message: 'Tenant ID must be alphanumeric and contain only letters, numbers, hyphens, and underscores'
      });
    }

    // Set tenant ID on request
    req.tenantId = tenantId;

    // Add tenant context to logger
    req.logger = logger.withTenant(tenantId);

    // If multi-tenancy is enabled, enforce isolation
    if (process.env.TENANT_ISOLATION_ENABLED === 'true') {
      // Validate user has access to this tenant
      if (req.user && req.user.tenantId !== tenantId) {
        // Check if user has multi-tenant access
        const userRoles = req.user.roles || [];
        if (!userRoles.includes('super_admin') && !userRoles.includes('multi_tenant_admin')) {
          logger.security.authFailure(req.user.email, 'tenant_access_denied', {
            requestedTenantId: tenantId,
            userTenantId: req.user.tenantId,
            endpoint: req.originalUrl,
            method: req.method
          });

          return res.status(403).json({
            error: 'Tenant access denied',
            message: 'You do not have access to the requested tenant'
          });
        }
      }
    }

    // Log tenant access
    req.logger.debug('Tenant context established', {
      tenantId,
      userId: req.user?.id,
      endpoint: req.originalUrl,
      method: req.method
    });

    next();
  } catch (error) {
    logger.error('Tenant middleware error:', error);
    return res.status(500).json({
      error: 'Tenant service error',
      message: 'An error occurred while processing tenant information'
    });
  }
};

/**
 * Validate tenant ID format
 */
const isValidTenantId = (tenantId) => {
  if (!tenantId || typeof tenantId !== 'string') {
    return false;
  }

  // Tenant ID should be alphanumeric with hyphens and underscores
  // Length between 1 and 100 characters
  const tenantIdRegex = /^[a-zA-Z0-9_-]{1,100}$/;
  return tenantIdRegex.test(tenantId);
};

/**
 * Get tenant-specific database query options
 */
const getTenantQueryOptions = (req, baseOptions = {}) => {
  const tenantId = getTenantId(req);
  
  return {
    ...baseOptions,
    where: {
      tenantId,
      ...baseOptions.where
    }
  };
};

/**
 * Tenant-aware model finder
 */
const findByTenant = (Model) => {
  return {
    findOne: (req, options = {}) => {
      return Model.findOne(getTenantQueryOptions(req, options));
    },
    
    findAll: (req, options = {}) => {
      return Model.findAll(getTenantQueryOptions(req, options));
    },
    
    findByPk: async (req, id, options = {}) => {
      const record = await Model.findByPk(id, options);
      if (record && record.tenantId !== getTenantId(req)) {
        return null; // Record exists but belongs to different tenant
      }
      return record;
    },
    
    count: (req, options = {}) => {
      return Model.count(getTenantQueryOptions(req, options));
    },
    
    create: (req, data, options = {}) => {
      return Model.create({
        ...data,
        tenantId: getTenantId(req)
      }, options);
    },
    
    update: async (req, data, options = {}) => {
      return Model.update(data, getTenantQueryOptions(req, options));
    },
    
    destroy: (req, options = {}) => {
      return Model.destroy(getTenantQueryOptions(req, options));
    }
  };
};

/**
 * Tenant validation middleware for specific operations
 */
const validateTenantAccess = (resourceTenantId) => {
  return (req, res, next) => {
    const requestTenantId = getTenantId(req);
    
    if (resourceTenantId !== requestTenantId) {
      logger.security.suspiciousActivity('Cross-tenant access attempt', {
        userId: req.user?.id,
        requestTenantId,
        resourceTenantId,
        endpoint: req.originalUrl,
        method: req.method,
        ipAddress: req.ip
      });

      return res.status(403).json({
        error: 'Resource access denied',
        message: 'You do not have access to this resource'
      });
    }

    next();
  };
};

/**
 * Tenant-specific resource URL generator
 */
const generateTenantUrl = (basePath, tenantId, resourcePath = '') => {
  const cleanBasePath = basePath.replace(/\/$/, '');
  const cleanResourcePath = resourcePath.replace(/^\//, '');
  
  if (process.env.TENANT_URL_STYLE === 'subdomain') {
    // Subdomain style: https://tenant.example.com/api/resource
    const baseUrl = process.env.BASE_URL || 'https://localhost:3000';
    const domain = baseUrl.replace(/^https?:\/\//, '');
    return `https://${tenantId}.${domain}${cleanBasePath}/${cleanResourcePath}`;
  } else {
    // Path style: https://example.com/tenant/api/resource
    return `${cleanBasePath}/${tenantId}/${cleanResourcePath}`;
  }
};

/**
 * Tenant configuration resolver
 */
const getTenantConfig = (tenantId) => {
  // In a real implementation, this would fetch from database
  // For now, return default configuration with tenant-specific overrides
  
  const defaultConfig = {
    name: tenantId,
    features: {
      depEnrollment: true,
      manualEnrollment: true,
      deviceAttestation: process.env.REQUIRE_DEVICE_ATTESTATION === 'true',
      multiUser: false
    },
    limits: {
      maxDevices: parseInt(process.env.MAX_DEVICES_PER_TENANT) || 1000,
      maxEnrollmentSessions: parseInt(process.env.MAX_ENROLLMENT_SESSIONS) || 100,
      enrollmentTimeoutMinutes: parseInt(process.env.ENROLLMENT_TIMEOUT_MINUTES) || 30
    },
    branding: {
      organizationName: tenantId.charAt(0).toUpperCase() + tenantId.slice(1),
      supportEmail: process.env.SUPPORT_EMAIL || `support@${tenantId}.com`,
      supportPhone: process.env.SUPPORT_PHONE
    }
  };

  // Apply tenant-specific overrides from environment variables
  const tenantConfigKey = `TENANT_CONFIG_${tenantId.toUpperCase()}`;
  const tenantConfigOverride = process.env[tenantConfigKey];
  
  if (tenantConfigOverride) {
    try {
      const override = JSON.parse(tenantConfigOverride);
      return { ...defaultConfig, ...override };
    } catch (error) {
      logger.warn(`Invalid tenant config override for ${tenantId}:`, error);
    }
  }

  return defaultConfig;
};

/**
 * Middleware to add tenant configuration to request
 */
const addTenantConfig = (req, res, next) => {
  try {
    const tenantId = getTenantId(req);
    req.tenantConfig = getTenantConfig(tenantId);
    next();
  } catch (error) {
    logger.error('Error loading tenant configuration:', error);
    return res.status(500).json({
      error: 'Configuration error',
      message: 'Failed to load tenant configuration'
    });
  }
};

/**
 * Tenant statistics helper
 */
const getTenantStats = async (tenantId) => {
  try {
    const Device = require('../models/Device');
    const EnrollmentSession = require('../models/EnrollmentSession');
    const EnrollmentProfile = require('../models/EnrollmentProfile');

    const [
      totalDevices,
      enrolledDevices,
      pendingEnrollments,
      failedEnrollments,
      activeProfiles
    ] = await Promise.all([
      Device.count({ where: { tenantId } }),
      Device.count({ where: { tenantId, enrollmentStatus: 'Enrolled' } }),
      EnrollmentSession.count({ 
        where: { 
          tenantId, 
          status: ['Initiated', 'InProgress', 'PendingUserAction'] 
        } 
      }),
      EnrollmentSession.count({ 
        where: { tenantId, status: 'Failed' } 
      }),
      EnrollmentProfile.count({ 
        where: { tenantId, isActive: true } 
      })
    ]);

    return {
      devices: {
        total: totalDevices,
        enrolled: enrolledDevices,
        enrollmentRate: totalDevices > 0 ? (enrolledDevices / totalDevices) * 100 : 0
      },
      enrollments: {
        pending: pendingEnrollments,
        failed: failedEnrollments
      },
      profiles: {
        active: activeProfiles
      }
    };
  } catch (error) {
    logger.error('Error getting tenant stats:', error);
    throw error;
  }
};

module.exports = {
  tenantMiddleware,
  getTenantId,
  isValidTenantId,
  getTenantQueryOptions,
  findByTenant,
  validateTenantAccess,
  generateTenantUrl,
  getTenantConfig,
  addTenantConfig,
  getTenantStats
};