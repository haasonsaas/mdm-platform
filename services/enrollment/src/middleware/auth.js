const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');

/**
 * Authentication middleware for API endpoints
 */
const authMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader) {
      return res.status(401).json({
        error: 'Authorization header required',
        message: 'Please provide a valid authorization token'
      });
    }

    // Extract token from Bearer token format
    const token = authHeader.startsWith('Bearer ') 
      ? authHeader.slice(7) 
      : authHeader;

    if (!token) {
      return res.status(401).json({
        error: 'Token required',
        message: 'Please provide a valid authorization token'
      });
    }

    // Verify JWT token
    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      logger.error('JWT_SECRET not configured');
      return res.status(500).json({
        error: 'Authentication service misconfigured'
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, jwtSecret);
    } catch (jwtError) {
      if (jwtError.name === 'TokenExpiredError') {
        return res.status(401).json({
          error: 'Token expired',
          message: 'Your session has expired. Please authenticate again.'
        });
      } else if (jwtError.name === 'JsonWebTokenError') {
        return res.status(401).json({
          error: 'Invalid token',
          message: 'The provided token is invalid'
        });
      } else {
        throw jwtError;
      }
    }

    // Validate token payload
    if (!decoded.userId || !decoded.tenantId) {
      return res.status(401).json({
        error: 'Invalid token payload',
        message: 'Token does not contain required user information'
      });
    }

    // Check if token is not expired (additional check)
    if (decoded.exp && Date.now() >= decoded.exp * 1000) {
      return res.status(401).json({
        error: 'Token expired',
        message: 'Your session has expired. Please authenticate again.'
      });
    }

    // Add user information to request
    req.user = {
      id: decoded.userId,
      email: decoded.email,
      tenantId: decoded.tenantId,
      roles: decoded.roles || [],
      permissions: decoded.permissions || [],
      sessionId: decoded.sessionId,
      issuedAt: decoded.iat,
      expiresAt: decoded.exp
    };

    // Add tenant information to request
    req.tenantId = decoded.tenantId;

    // Log successful authentication
    logger.security.authSuccess(req.user, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
      endpoint: req.originalUrl,
      method: req.method
    });

    next();
  } catch (error) {
    logger.error('Authentication middleware error:', error);
    
    // Don't expose internal errors to client
    return res.status(500).json({
      error: 'Authentication service error',
      message: 'An internal error occurred during authentication'
    });
  }
};

/**
 * Role-based authorization middleware
 */
const requireRole = (...requiredRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
        message: 'Please authenticate to access this resource'
      });
    }

    const userRoles = req.user.roles || [];
    const hasRole = requiredRoles.some(role => userRoles.includes(role));

    if (!hasRole) {
      logger.security.authFailure(req.user.email, 'insufficient_role', {
        requiredRoles,
        userRoles,
        endpoint: req.originalUrl,
        method: req.method
      });

      return res.status(403).json({
        error: 'Insufficient permissions',
        message: `This action requires one of the following roles: ${requiredRoles.join(', ')}`
      });
    }

    next();
  };
};

/**
 * Permission-based authorization middleware
 */
const requirePermission = (...requiredPermissions) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: 'Authentication required',
        message: 'Please authenticate to access this resource'
      });
    }

    const userPermissions = req.user.permissions || [];
    const hasPermission = requiredPermissions.some(permission => 
      userPermissions.includes(permission)
    );

    if (!hasPermission) {
      logger.security.authFailure(req.user.email, 'insufficient_permission', {
        requiredPermissions,
        userPermissions,
        endpoint: req.originalUrl,
        method: req.method
      });

      return res.status(403).json({
        error: 'Insufficient permissions',
        message: `This action requires one of the following permissions: ${requiredPermissions.join(', ')}`
      });
    }

    next();
  };
};

/**
 * Tenant isolation middleware
 */
const requireTenantAccess = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      error: 'Authentication required'
    });
  }

  // Get tenant ID from various sources
  const requestedTenantId = req.params.tenantId || 
                           req.query.tenantId || 
                           req.headers['x-tenant-id'] ||
                           req.body.tenantId;

  // If no specific tenant requested, use user's tenant
  if (!requestedTenantId) {
    req.tenantId = req.user.tenantId;
    return next();
  }

  // Check if user has access to requested tenant
  if (requestedTenantId !== req.user.tenantId) {
    // Check if user has multi-tenant access role
    const userRoles = req.user.roles || [];
    if (!userRoles.includes('super_admin') && !userRoles.includes('multi_tenant_admin')) {
      logger.security.authFailure(req.user.email, 'tenant_access_denied', {
        requestedTenantId,
        userTenantId: req.user.tenantId,
        endpoint: req.originalUrl
      });

      return res.status(403).json({
        error: 'Tenant access denied',
        message: 'You do not have access to the requested tenant'
      });
    }
  }

  req.tenantId = requestedTenantId;
  next();
};

/**
 * API key authentication middleware (for service-to-service communication)
 */
const apiKeyAuth = async (req, res, next) => {
  try {
    const apiKey = req.headers['x-api-key'];
    
    if (!apiKey) {
      return res.status(401).json({
        error: 'API key required',
        message: 'Please provide a valid API key in the X-API-Key header'
      });
    }

    // In a real implementation, you would validate the API key against a database
    // For now, we'll use environment variables
    const validApiKeys = (process.env.VALID_API_KEYS || '').split(',').filter(Boolean);
    
    if (!validApiKeys.includes(apiKey)) {
      logger.security.authFailure('api_key', 'invalid_api_key', {
        providedKey: apiKey.substring(0, 8) + '...',
        endpoint: req.originalUrl,
        ipAddress: req.ip
      });

      return res.status(401).json({
        error: 'Invalid API key',
        message: 'The provided API key is invalid'
      });
    }

    // Set service user context
    req.user = {
      id: 'service',
      type: 'service',
      tenantId: 'default', // Services typically operate across tenants
      roles: ['service'],
      permissions: ['*'] // Services typically have full permissions
    };

    req.tenantId = 'default';

    logger.info('API key authentication successful', {
      apiKey: apiKey.substring(0, 8) + '...',
      endpoint: req.originalUrl,
      ipAddress: req.ip
    });

    next();
  } catch (error) {
    logger.error('API key authentication error:', error);
    return res.status(500).json({
      error: 'Authentication service error'
    });
  }
};

/**
 * Optional authentication middleware (allows both authenticated and anonymous access)
 */
const optionalAuth = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  
  if (!authHeader) {
    // No auth header, continue as anonymous
    req.user = null;
    req.tenantId = 'default';
    return next();
  }

  // Try to authenticate, but don't fail if invalid
  try {
    await authMiddleware(req, res, () => {});
  } catch (error) {
    // Authentication failed, continue as anonymous
    req.user = null;
    req.tenantId = 'default';
  }
  
  next();
};

/**
 * Generate JWT token for user
 */
const generateToken = (user, options = {}) => {
  const payload = {
    userId: user.id,
    email: user.email,
    tenantId: user.tenantId,
    roles: user.roles || [],
    permissions: user.permissions || [],
    sessionId: options.sessionId || require('crypto').randomBytes(16).toString('hex')
  };

  const tokenOptions = {
    expiresIn: options.expiresIn || process.env.JWT_EXPIRES_IN || '24h',
    issuer: options.issuer || 'mdm-enrollment-service',
    audience: options.audience || 'mdm-clients'
  };

  return jwt.sign(payload, process.env.JWT_SECRET, tokenOptions);
};

/**
 * Verify and decode token without middleware
 */
const verifyToken = (token) => {
  try {
    return jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    throw new Error(`Token verification failed: ${error.message}`);
  }
};

module.exports = {
  authMiddleware,
  requireRole,
  requirePermission,
  requireTenantAccess,
  apiKeyAuth,
  optionalAuth,
  generateToken,
  verifyToken
};