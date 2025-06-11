const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const certificateService = require('../services/certificateService');
const logger = require('../utils/logger');
const { getTenantId } = require('../middleware/tenant');
const { errorResponses } = require('../middleware/errorHandler');

const router = express.Router();

/**
 * POST /api/v1/certificates/identity
 * Generate identity certificate for device
 */
router.post('/identity',
  [
    body('commonName').notEmpty().withMessage('Common name is required'),
    body('serialNumber').optional().isString(),
    body('validityDays').optional().isInt({ min: 1, max: 3650 }),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { commonName, serialNumber, validityDays } = req.body;

      const certificate = await certificateService.generateIdentityCertificate({
        commonName,
        serialNumber,
        tenantId,
        validityDays
      });

      logger.info('Identity certificate generated:', {
        certificateId: certificate.id,
        commonName,
        tenantId,
        userId: req.user?.id
      });

      res.status(201).json({
        success: true,
        data: {
          id: certificate.id,
          commonName: certificate.commonName,
          serialNumber: certificate.serialNumber,
          validFrom: certificate.validFrom,
          validUntil: certificate.validUntil,
          fingerprint: certificate.fingerprint,
          pemData: certificate.pemData,
          p12Data: certificate.p12Data // Base64 encoded
        },
        message: 'Identity certificate generated successfully'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/certificates/scep/challenge
 * Generate SCEP challenge for device enrollment
 */
router.post('/scep/challenge',
  [
    body('deviceInfo').optional().isObject(),
    body('deviceInfo.udid').optional().isString(),
    body('deviceInfo.serialNumber').optional().isString(),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { deviceInfo = {} } = req.body;

      const challenge = certificateService.generateSCEPChallenge(tenantId, deviceInfo);

      logger.info('SCEP challenge generated:', {
        tenantId,
        deviceUdid: deviceInfo.udid,
        challengeLength: challenge.length,
        userId: req.user?.id
      });

      res.json({
        success: true,
        data: {
          challenge,
          scepUrl: `${process.env.MDM_SERVER_URL}/scep`,
          validFor: '30 minutes'
        },
        message: 'SCEP challenge generated successfully'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/certificates/scep/request
 * Process SCEP certificate request
 */
router.post('/scep/request',
  [
    body('challenge').notEmpty().withMessage('SCEP challenge is required'),
    body('csr').notEmpty().withMessage('Certificate signing request is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { challenge, csr } = req.body;

      const certificate = await certificateService.processSCEPRequest({
        challenge,
        csr
      }, tenantId);

      logger.info('SCEP certificate issued:', {
        certificateId: certificate.id,
        commonName: certificate.commonName,
        tenantId
      });

      res.json({
        success: true,
        data: {
          certificate: certificate.pemData,
          certificateId: certificate.id,
          commonName: certificate.commonName,
          validUntil: certificate.validUntil,
          fingerprint: certificate.fingerprint
        },
        message: 'Certificate issued successfully'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/certificates/validate
 * Validate certificate
 */
router.post('/validate',
  [
    body('certificate').notEmpty().withMessage('Certificate PEM data is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const { certificate } = req.body;

      const validation = certificateService.validateCertificate(certificate);

      res.json({
        success: true,
        data: validation
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/certificates/:id/info
 * Get certificate information
 */
router.get('/:id/info',
  [
    param('id').isUUID().withMessage('Valid certificate ID is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      // In a real implementation, you would fetch certificate from database
      // For now, return a placeholder response
      
      res.json({
        success: true,
        data: {
          id: req.params.id,
          status: 'active',
          message: 'Certificate info retrieval not implemented'
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/certificates/:id/revoke
 * Revoke certificate
 */
router.post('/:id/revoke',
  [
    param('id').isUUID().withMessage('Valid certificate ID is required'),
    body('reason').optional().isIn([
      'unspecified', 'keyCompromise', 'cACompromise', 'affiliationChanged',
      'superseded', 'cessationOfOperation', 'certificateHold'
    ]),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const tenantId = getTenantId(req);
      const { id } = req.params;
      const { reason = 'unspecified' } = req.body;

      // In a real implementation, you would:
      // 1. Find certificate in database
      // 2. Validate ownership by tenant
      // 3. Revoke the certificate
      
      const result = await certificateService.revokeCertificate(id, reason);

      logger.security.suspiciousActivity('Certificate revoked', {
        certificateId: id,
        reason,
        tenantId,
        userId: req.user?.id
      });

      res.json({
        success: true,
        data: result,
        message: 'Certificate revoked successfully'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/certificates/ca/info
 * Get CA certificate information
 */
router.get('/ca/info', async (req, res, next) => {
  try {
    // In a real implementation, you would return actual CA certificate info
    
    res.json({
      success: true,
      data: {
        issuer: 'MDM Root CA',
        subject: 'MDM Root CA',
        fingerprint: process.env.CA_CERT_FINGERPRINT || 'Not configured',
        scepUrl: `${process.env.MDM_SERVER_URL}/scep`,
        crlUrl: `${process.env.MDM_SERVER_URL}/crl`,
        ocspUrl: `${process.env.MDM_SERVER_URL}/ocsp`
      }
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/v1/certificates/ca/download
 * Download CA certificate
 */
router.get('/ca/download', async (req, res, next) => {
  try {
    const fs = require('fs');
    const path = require('path');
    
    const caCertPath = process.env.CA_CERT_PATH;
    
    if (!caCertPath || !fs.existsSync(caCertPath)) {
      throw errorResponses.notFound('CA certificate not found');
    }

    const caCert = fs.readFileSync(caCertPath, 'utf8');
    
    res.setHeader('Content-Type', 'application/x-pem-file');
    res.setHeader('Content-Disposition', 'attachment; filename="ca_certificate.pem"');
    res.send(caCert);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/v1/certificates/ca/generate
 * Generate new CA certificate (admin only)
 */
router.post('/ca/generate',
  [
    body('commonName').optional().isString().trim(),
    body('organizationName').optional().isString().trim(),
    body('validityYears').optional().isInt({ min: 1, max: 30 }),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      // Check if user has admin role
      const userRoles = req.user?.roles || [];
      if (!userRoles.includes('admin') && !userRoles.includes('super_admin')) {
        throw errorResponses.forbidden('Admin access required');
      }

      const { commonName, organizationName, validityYears } = req.body;

      const caInfo = await certificateService.generateCA({
        commonName,
        organizationName,
        validityYears
      });

      logger.security.suspiciousActivity('CA certificate generated', {
        commonName: commonName || 'MDM Root CA',
        validityYears: validityYears || 10,
        userId: req.user?.id,
        tenantId: getTenantId(req)
      });

      res.json({
        success: true,
        data: {
          fingerprint: caInfo.fingerprint,
          validUntil: caInfo.validUntil,
          certificate: caInfo.certificate // PEM format
        },
        message: 'CA certificate generated successfully'
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/certificates/stats
 * Get certificate statistics
 */
router.get('/stats', async (req, res, next) => {
  try {
    const tenantId = getTenantId(req);
    
    // In a real implementation, you would query certificate database
    // For now, return placeholder stats
    
    const stats = {
      total: 0,
      active: 0,
      revoked: 0,
      expired: 0,
      expiringSoon: 0, // Expiring in next 30 days
      byType: {
        identity: 0,
        ca: 0,
        intermediate: 0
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

/**
 * POST /api/v1/certificates/parse
 * Parse certificate information from PEM data
 */
router.post('/parse',
  [
    body('certificate').notEmpty().withMessage('Certificate PEM data is required'),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        throw errorResponses.badRequest('Validation failed', errors.array());
      }

      const { certificate } = req.body;

      const info = certificateService.getCertificateInfo(certificate);

      res.json({
        success: true,
        data: info
      });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;