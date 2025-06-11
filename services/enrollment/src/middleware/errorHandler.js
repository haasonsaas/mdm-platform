const logger = require('../utils/logger');

/**
 * Global error handling middleware
 */
const errorHandler = (error, req, res, next) => {
  // Log the error with context
  const errorContext = {
    method: req.method,
    url: req.originalUrl,
    userAgent: req.get('User-Agent'),
    ip: req.ip,
    userId: req.user?.id,
    tenantId: req.tenantId,
    requestId: req.requestId,
    timestamp: new Date().toISOString()
  };

  // Determine error type and appropriate response
  let statusCode = 500;
  let errorResponse = {
    error: 'Internal Server Error',
    message: 'An unexpected error occurred',
    timestamp: new Date().toISOString()
  };

  // Handle different error types
  if (error.name === 'ValidationError') {
    statusCode = 400;
    errorResponse = {
      error: 'Validation Error',
      message: error.message,
      details: error.details || [],
      timestamp: new Date().toISOString()
    };
    
    logger.warn('Validation error:', { ...errorContext, error: error.message });
  } 
  else if (error.name === 'UnauthorizedError' || error.status === 401) {
    statusCode = 401;
    errorResponse = {
      error: 'Unauthorized',
      message: error.message || 'Authentication required',
      timestamp: new Date().toISOString()
    };
    
    logger.security.authFailure(req.user?.email || 'unknown', 'authentication_error', {
      ...errorContext,
      error: error.message
    });
  }
  else if (error.status === 403) {
    statusCode = 403;
    errorResponse = {
      error: 'Forbidden',
      message: error.message || 'Access denied',
      timestamp: new Date().toISOString()
    };
    
    logger.security.authFailure(req.user?.email || 'unknown', 'authorization_error', {
      ...errorContext,
      error: error.message
    });
  }
  else if (error.status === 404 || error.name === 'NotFoundError') {
    statusCode = 404;
    errorResponse = {
      error: 'Not Found',
      message: error.message || 'Resource not found',
      timestamp: new Date().toISOString()
    };
    
    logger.info('Resource not found:', { ...errorContext, error: error.message });
  }
  else if (error.status === 409 || error.name === 'ConflictError') {
    statusCode = 409;
    errorResponse = {
      error: 'Conflict',
      message: error.message || 'Resource conflict',
      timestamp: new Date().toISOString()
    };
    
    logger.warn('Resource conflict:', { ...errorContext, error: error.message });
  }
  else if (error.status === 429 || error.name === 'TooManyRequestsError') {
    statusCode = 429;
    errorResponse = {
      error: 'Too Many Requests',
      message: error.message || 'Rate limit exceeded',
      timestamp: new Date().toISOString(),
      retryAfter: error.retryAfter || 60
    };
    
    logger.security.rateLimitExceeded(req.ip, req.originalUrl, errorContext);
  }
  else if (error.name === 'SequelizeValidationError') {
    statusCode = 400;
    errorResponse = {
      error: 'Database Validation Error',
      message: 'Invalid data provided',
      details: error.errors?.map(err => ({
        field: err.path,
        message: err.message,
        value: err.value
      })) || [],
      timestamp: new Date().toISOString()
    };
    
    logger.warn('Database validation error:', { ...errorContext, error: error.message });
  }
  else if (error.name === 'SequelizeUniqueConstraintError') {
    statusCode = 409;
    errorResponse = {
      error: 'Duplicate Resource',
      message: 'Resource already exists',
      details: error.errors?.map(err => ({
        field: err.path,
        message: err.message
      })) || [],
      timestamp: new Date().toISOString()
    };
    
    logger.warn('Duplicate resource error:', { ...errorContext, error: error.message });
  }
  else if (error.name === 'SequelizeForeignKeyConstraintError') {
    statusCode = 400;
    errorResponse = {
      error: 'Reference Error',
      message: 'Referenced resource does not exist',
      timestamp: new Date().toISOString()
    };
    
    logger.warn('Foreign key constraint error:', { ...errorContext, error: error.message });
  }
  else if (error.name === 'SequelizeConnectionError') {
    statusCode = 503;
    errorResponse = {
      error: 'Service Unavailable',
      message: 'Database connection error',
      timestamp: new Date().toISOString()
    };
    
    logger.error('Database connection error:', { ...errorContext, error: error.message });
  }
  else if (error.code === 'ENOTFOUND' || error.code === 'ECONNREFUSED') {
    statusCode = 503;
    errorResponse = {
      error: 'Service Unavailable',
      message: 'External service unavailable',
      timestamp: new Date().toISOString()
    };
    
    logger.error('External service error:', { ...errorContext, error: error.message });
  }
  else if (error.type === 'entity.parse.failed') {
    statusCode = 400;
    errorResponse = {
      error: 'Parse Error',
      message: 'Invalid JSON in request body',
      timestamp: new Date().toISOString()
    };
    
    logger.warn('JSON parse error:', { ...errorContext, error: error.message });
  }
  else if (error.type === 'entity.too.large') {
    statusCode = 413;
    errorResponse = {
      error: 'Payload Too Large',
      message: 'Request body exceeds maximum size',
      timestamp: new Date().toISOString()
    };
    
    logger.warn('Payload too large:', { ...errorContext, error: error.message });
  }
  else {
    // Generic server error
    logger.error('Unhandled error:', { 
      ...errorContext, 
      error: error.message,
      stack: error.stack,
      errorName: error.name,
      errorCode: error.code
    });
  }

  // Add request ID to response if available
  if (req.requestId) {
    errorResponse.requestId = req.requestId;
  }

  // Add error code for specific errors
  if (error.code) {
    errorResponse.code = error.code;
  }

  // In development, include stack trace
  if (process.env.NODE_ENV === 'development' && statusCode === 500) {
    errorResponse.stack = error.stack;
    errorResponse.details = {
      name: error.name,
      code: error.code,
      sql: error.sql // For database errors
    };
  }

  // Security headers for error responses
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-XSS-Protection': '1; mode=block'
  });

  res.status(statusCode).json(errorResponse);
};

/**
 * Async error wrapper for route handlers
 */
const asyncHandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

/**
 * 404 handler for unmatched routes
 */
const notFoundHandler = (req, res, next) => {
  const error = new Error(`Route ${req.method} ${req.originalUrl} not found`);
  error.status = 404;
  error.name = 'NotFoundError';
  next(error);
};

/**
 * Custom error classes
 */
class ValidationError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

class NotFoundError extends Error {
  constructor(message = 'Resource not found') {
    super(message);
    this.name = 'NotFoundError';
    this.status = 404;
  }
}

class ConflictError extends Error {
  constructor(message = 'Resource conflict') {
    super(message);
    this.name = 'ConflictError';
    this.status = 409;
  }
}

class UnauthorizedError extends Error {
  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'UnauthorizedError';
    this.status = 401;
  }
}

class ForbiddenError extends Error {
  constructor(message = 'Access denied') {
    super(message);
    this.name = 'ForbiddenError';
    this.status = 403;
  }
}

class TooManyRequestsError extends Error {
  constructor(message = 'Rate limit exceeded', retryAfter = 60) {
    super(message);
    this.name = 'TooManyRequestsError';
    this.status = 429;
    this.retryAfter = retryAfter;
  }
}

class ServiceUnavailableError extends Error {
  constructor(message = 'Service temporarily unavailable') {
    super(message);
    this.name = 'ServiceUnavailableError';
    this.status = 503;
  }
}

/**
 * Error response helpers
 */
const errorResponses = {
  badRequest: (message = 'Bad Request', details = []) => {
    const error = new ValidationError(message, details);
    return error;
  },
  
  unauthorized: (message = 'Authentication required') => {
    return new UnauthorizedError(message);
  },
  
  forbidden: (message = 'Access denied') => {
    return new ForbiddenError(message);
  },
  
  notFound: (message = 'Resource not found') => {
    return new NotFoundError(message);
  },
  
  conflict: (message = 'Resource conflict') => {
    return new ConflictError(message);
  },
  
  tooManyRequests: (message = 'Rate limit exceeded', retryAfter = 60) => {
    return new TooManyRequestsError(message, retryAfter);
  },
  
  serviceUnavailable: (message = 'Service temporarily unavailable') => {
    return new ServiceUnavailableError(message);
  }
};

/**
 * Request ID middleware
 */
const requestId = (req, res, next) => {
  const id = req.headers['x-request-id'] || 
            require('crypto').randomBytes(16).toString('hex');
  
  req.requestId = id;
  res.set('X-Request-ID', id);
  
  next();
};

module.exports = {
  errorHandler,
  asyncHandler,
  notFoundHandler,
  requestId,
  ValidationError,
  NotFoundError,
  ConflictError,
  UnauthorizedError,
  ForbiddenError,
  TooManyRequestsError,
  ServiceUnavailableError,
  errorResponses
};