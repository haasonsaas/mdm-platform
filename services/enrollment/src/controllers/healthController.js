const express = require('express');
const database = require('../config/database');
const depService = require('../services/depService');
const logger = require('../utils/logger');

const router = express.Router();

/**
 * GET /health
 * Basic health check endpoint
 */
router.get('/', async (req, res) => {
  try {
    const health = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      service: 'mdm-enrollment-service',
      version: process.env.npm_package_version || '1.0.0',
      environment: process.env.NODE_ENV || 'development',
      uptime: process.uptime()
    };

    res.json(health);
  } catch (error) {
    logger.error('Health check failed:', error);
    res.status(500).json({
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      error: error.message
    });
  }
});

/**
 * GET /health/detailed
 * Detailed health check with component status
 */
router.get('/detailed', async (req, res) => {
  const healthChecks = [];
  let overallStatus = 'healthy';

  // Database health check
  try {
    const dbHealth = await database.healthCheck();
    healthChecks.push({
      component: 'database',
      ...dbHealth
    });
    
    if (dbHealth.status !== 'healthy') {
      overallStatus = 'unhealthy';
    }
  } catch (error) {
    healthChecks.push({
      component: 'database',
      status: 'unhealthy',
      error: error.message
    });
    overallStatus = 'unhealthy';
  }

  // DEP Service health check
  try {
    if (process.env.MOCK_APPLE_DEP !== 'true') {
      // Only check actual DEP service if not in mock mode
      await depService.getAccountInfo();
    }
    
    healthChecks.push({
      component: 'dep_service',
      status: 'healthy',
      mockMode: process.env.MOCK_APPLE_DEP === 'true'
    });
  } catch (error) {
    healthChecks.push({
      component: 'dep_service',
      status: 'unhealthy',
      error: error.message,
      mockMode: process.env.MOCK_APPLE_DEP === 'true'
    });
    // DEP service failure doesn't make the entire service unhealthy
    // as manual enrollment can still work
  }

  // Memory usage check
  const memUsage = process.memoryUsage();
  const memoryCheck = {
    component: 'memory',
    status: 'healthy',
    usage: {
      rss: `${Math.round(memUsage.rss / 1024 / 1024)}MB`,
      heapTotal: `${Math.round(memUsage.heapTotal / 1024 / 1024)}MB`,
      heapUsed: `${Math.round(memUsage.heapUsed / 1024 / 1024)}MB`,
      external: `${Math.round(memUsage.external / 1024 / 1024)}MB`
    }
  };

  // Check if memory usage is concerning (over 500MB heap used)
  if (memUsage.heapUsed > 500 * 1024 * 1024) {
    memoryCheck.status = 'warning';
    memoryCheck.message = 'High memory usage detected';
  }

  healthChecks.push(memoryCheck);

  // Certificate paths check
  const certCheck = {
    component: 'certificates',
    status: 'healthy',
    certificates: {}
  };

  const certPaths = {
    mdmPushCert: process.env.MDM_PUSH_CERT_PATH,
    mdmPushKey: process.env.MDM_PUSH_KEY_PATH,
    caCert: process.env.CA_CERT_PATH,
    caKey: process.env.CA_KEY_PATH,
    signingCert: process.env.SIGNING_CERT_PATH,
    signingKey: process.env.SIGNING_KEY_PATH
  };

  const fs = require('fs');
  for (const [name, path] of Object.entries(certPaths)) {
    if (path) {
      try {
        const exists = fs.existsSync(path);
        certCheck.certificates[name] = {
          path,
          exists,
          ...(exists && {
            size: fs.statSync(path).size,
            modified: fs.statSync(path).mtime
          })
        };
        
        if (!exists) {
          certCheck.status = 'warning';
        }
      } catch (error) {
        certCheck.certificates[name] = {
          path,
          exists: false,
          error: error.message
        };
        certCheck.status = 'warning';
      }
    }
  }

  healthChecks.push(certCheck);

  // Environment configuration check
  const configCheck = {
    component: 'configuration',
    status: 'healthy',
    config: {
      nodeEnv: process.env.NODE_ENV,
      port: process.env.PORT,
      jwtConfigured: !!process.env.JWT_SECRET,
      mdmServerUrl: process.env.MDM_SERVER_URL,
      tenantIsolationEnabled: process.env.TENANT_ISOLATION_ENABLED === 'true',
      mockDepMode: process.env.MOCK_APPLE_DEP === 'true'
    }
  };

  // Check for required configuration
  const requiredConfig = ['JWT_SECRET', 'MDM_SERVER_URL'];
  const missingConfig = requiredConfig.filter(key => !process.env[key]);
  
  if (missingConfig.length > 0) {
    configCheck.status = 'warning';
    configCheck.missingConfig = missingConfig;
  }

  healthChecks.push(configCheck);

  // Determine overall status
  const hasUnhealthy = healthChecks.some(check => check.status === 'unhealthy');
  const hasWarning = healthChecks.some(check => check.status === 'warning');
  
  if (hasUnhealthy) {
    overallStatus = 'unhealthy';
  } else if (hasWarning) {
    overallStatus = 'warning';
  }

  const detailedHealth = {
    status: overallStatus,
    timestamp: new Date().toISOString(),
    service: 'mdm-enrollment-service',
    version: process.env.npm_package_version || '1.0.0',
    environment: process.env.NODE_ENV || 'development',
    uptime: process.uptime(),
    components: healthChecks
  };

  // Return appropriate status code
  const statusCode = overallStatus === 'unhealthy' ? 503 : 200;
  res.status(statusCode).json(detailedHealth);
});

/**
 * GET /health/readiness
 * Kubernetes readiness probe endpoint
 */
router.get('/readiness', async (req, res) => {
  try {
    // Check if service is ready to accept traffic
    await database.healthCheck();
    
    res.json({
      status: 'ready',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Readiness check failed:', error);
    res.status(503).json({
      status: 'not ready',
      timestamp: new Date().toISOString(),
      error: error.message
    });
  }
});

/**
 * GET /health/liveness
 * Kubernetes liveness probe endpoint
 */
router.get('/liveness', (req, res) => {
  // Simple liveness check - if we can respond, we're alive
  res.json({
    status: 'alive',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

/**
 * GET /health/metrics
 * Basic metrics endpoint
 */
router.get('/metrics', async (req, res) => {
  try {
    const Device = require('../models/Device');
    const EnrollmentSession = require('../models/EnrollmentSession');
    const EnrollmentProfile = require('../models/EnrollmentProfile');

    const [
      totalDevices,
      enrolledDevices,
      pendingEnrollments,
      totalSessions,
      activeProfiles
    ] = await Promise.all([
      Device.count(),
      Device.count({ where: { enrollmentStatus: 'Enrolled' } }),
      EnrollmentSession.count({ 
        where: { 
          status: ['Initiated', 'InProgress', 'PendingUserAction'] 
        } 
      }),
      EnrollmentSession.count(),
      EnrollmentProfile.count({ where: { isActive: true } })
    ]);

    const memUsage = process.memoryUsage();

    const metrics = {
      timestamp: new Date().toISOString(),
      service: {
        uptime: process.uptime(),
        version: process.env.npm_package_version || '1.0.0',
        environment: process.env.NODE_ENV || 'development'
      },
      memory: {
        rss: memUsage.rss,
        heapTotal: memUsage.heapTotal,
        heapUsed: memUsage.heapUsed,
        external: memUsage.external
      },
      devices: {
        total: totalDevices,
        enrolled: enrolledDevices,
        enrollmentRate: totalDevices > 0 ? (enrolledDevices / totalDevices) * 100 : 0
      },
      enrollments: {
        pending: pendingEnrollments,
        total: totalSessions
      },
      profiles: {
        active: activeProfiles
      }
    };

    res.json(metrics);
  } catch (error) {
    logger.error('Metrics collection failed:', error);
    res.status(500).json({
      error: 'Failed to collect metrics',
      message: error.message
    });
  }
});

module.exports = router;