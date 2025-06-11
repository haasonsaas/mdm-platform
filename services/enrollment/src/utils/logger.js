const winston = require('winston');
const path = require('path');

// Define log levels and colors
const logLevels = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3
};

const logColors = {
  error: 'red',
  warn: 'yellow',
  info: 'green',
  debug: 'blue'
};

// Add colors to winston
winston.addColors(logColors);

// Create logs directory if it doesn't exist
const fs = require('fs');
const logsDir = path.join(__dirname, '../../logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

// Define log format
const logFormat = winston.format.combine(
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss'
  }),
  winston.format.errors({ stack: true }),
  winston.format.json(),
  winston.format.prettyPrint()
);

// Console format for development
const consoleFormat = winston.format.combine(
  winston.format.colorize({ all: true }),
  winston.format.timestamp({
    format: 'HH:mm:ss'
  }),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    let metaStr = '';
    if (Object.keys(meta).length > 0) {
      metaStr = '\n' + JSON.stringify(meta, null, 2);
    }
    return `${timestamp} [${level}]: ${message}${metaStr}`;
  })
);

// Create transports
const transports = [];

// Console transport for development
if (process.env.NODE_ENV !== 'production') {
  transports.push(
    new winston.transports.Console({
      level: process.env.LOG_LEVEL || 'debug',
      format: consoleFormat,
      handleExceptions: true,
      handleRejections: true
    })
  );
}

// File transport for all environments
transports.push(
  // General log file
  new winston.transports.File({
    filename: path.join(logsDir, 'enrollment.log'),
    level: process.env.LOG_LEVEL || 'info',
    format: logFormat,
    maxsize: 10 * 1024 * 1024, // 10MB
    maxFiles: 5,
    tailable: true
  }),
  
  // Error log file
  new winston.transports.File({
    filename: path.join(logsDir, 'error.log'),
    level: 'error',
    format: logFormat,
    maxsize: 10 * 1024 * 1024, // 10MB
    maxFiles: 3,
    tailable: true
  })
);

// Create logger instance
const logger = winston.createLogger({
  levels: logLevels,
  format: logFormat,
  defaultMeta: {
    service: 'mdm-enrollment-service',
    version: process.env.npm_package_version || '1.0.0',
    environment: process.env.NODE_ENV || 'development',
    pid: process.pid
  },
  transports,
  exitOnError: false
});

// Handle uncaught exceptions and rejections
logger.exceptions.handle(
  new winston.transports.File({
    filename: path.join(logsDir, 'exceptions.log'),
    format: logFormat,
    maxsize: 10 * 1024 * 1024,
    maxFiles: 2
  })
);

logger.rejections.handle(
  new winston.transports.File({
    filename: path.join(logsDir, 'rejections.log'),
    format: logFormat,
    maxsize: 10 * 1024 * 1024,
    maxFiles: 2
  })
);

// Add request tracking utilities
logger.withRequestId = (requestId) => {
  return logger.child({ requestId });
};

logger.withTenant = (tenantId) => {
  return logger.child({ tenantId });
};

logger.withDevice = (deviceInfo) => {
  return logger.child({
    deviceUdid: deviceInfo.udid,
    deviceSerial: deviceInfo.serialNumber,
    deviceType: deviceInfo.deviceType
  });
};

logger.withUser = (userInfo) => {
  return logger.child({
    userId: userInfo.id,
    userEmail: userInfo.email
  });
};

// Security logging helpers
logger.security = {
  authSuccess: (userInfo, details = {}) => {
    logger.info('Authentication successful', {
      event: 'auth_success',
      userId: userInfo.id,
      userEmail: userInfo.email,
      ...details
    });
  },

  authFailure: (identifier, reason, details = {}) => {
    logger.warn('Authentication failed', {
      event: 'auth_failure',
      identifier,
      reason,
      ...details
    });
  },

  enrollmentStarted: (sessionInfo, details = {}) => {
    logger.info('Enrollment started', {
      event: 'enrollment_started',
      sessionToken: sessionInfo.sessionToken,
      enrollmentType: sessionInfo.enrollmentType,
      tenantId: sessionInfo.tenantId,
      ...details
    });
  },

  enrollmentCompleted: (deviceInfo, sessionInfo, details = {}) => {
    logger.info('Enrollment completed', {
      event: 'enrollment_completed',
      deviceUdid: deviceInfo.udid,
      deviceSerial: deviceInfo.serialNumber,
      sessionToken: sessionInfo.sessionToken,
      enrollmentType: sessionInfo.enrollmentType,
      tenantId: sessionInfo.tenantId,
      ...details
    });
  },

  enrollmentFailed: (sessionInfo, error, details = {}) => {
    logger.error('Enrollment failed', {
      event: 'enrollment_failed',
      sessionToken: sessionInfo.sessionToken,
      enrollmentType: sessionInfo.enrollmentType,
      tenantId: sessionInfo.tenantId,
      error: error.message,
      ...details
    });
  },

  suspiciousActivity: (description, details = {}) => {
    logger.warn('Suspicious activity detected', {
      event: 'suspicious_activity',
      description,
      ...details
    });
  },

  rateLimitExceeded: (identifier, endpoint, details = {}) => {
    logger.warn('Rate limit exceeded', {
      event: 'rate_limit_exceeded',
      identifier,
      endpoint,
      ...details
    });
  }
};

// Performance logging helpers
logger.performance = {
  start: (operation, details = {}) => {
    const startTime = Date.now();
    const operationId = require('crypto').randomBytes(8).toString('hex');
    
    logger.debug('Operation started', {
      event: 'operation_start',
      operationId,
      operation,
      startTime,
      ...details
    });
    
    return {
      operationId,
      startTime,
      end: (result = 'success', additionalDetails = {}) => {
        const endTime = Date.now();
        const duration = endTime - startTime;
        
        logger.debug('Operation completed', {
          event: 'operation_end',
          operationId,
          operation,
          result,
          duration,
          startTime,
          endTime,
          ...details,
          ...additionalDetails
        });
        
        return { operationId, duration, result };
      }
    };
  }
};

// Enrollment-specific logging helpers
logger.enrollment = {
  depProfileCreated: (profileInfo, details = {}) => {
    logger.info('DEP profile created', {
      event: 'dep_profile_created',
      profileUuid: profileInfo.uuid,
      profileName: profileInfo.name,
      tenantId: profileInfo.tenantId,
      ...details
    });
  },

  deviceSynced: (deviceInfo, details = {}) => {
    logger.info('Device synced from DEP', {
      event: 'device_synced',
      deviceSerial: deviceInfo.serialNumber,
      deviceModel: deviceInfo.model,
      tenantId: deviceInfo.tenantId,
      ...details
    });
  },

  mobileConfigGenerated: (sessionInfo, deviceInfo, details = {}) => {
    logger.info('Mobile config generated', {
      event: 'mobile_config_generated',
      sessionToken: sessionInfo.sessionToken,
      deviceUdid: deviceInfo.udid,
      deviceSerial: deviceInfo.serialNumber,
      ...details
    });
  },

  certificateIssued: (certInfo, details = {}) => {
    logger.info('Certificate issued', {
      event: 'certificate_issued',
      certificateId: certInfo.id,
      commonName: certInfo.commonName,
      tenantId: certInfo.tenantId,
      ...details
    });
  }
};

// Add stream interface for Morgan HTTP logging
logger.stream = {
  write: (message) => {
    logger.info(message.trim());
  }
};

// Graceful shutdown handling
const gracefulShutdown = () => {
  logger.info('Shutting down logger...');
  logger.end();
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

module.exports = logger;