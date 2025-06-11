const { DataTypes } = require('sequelize');
const database = require('../config/database');

const EnrollmentSession = database.define('EnrollmentSession', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  sessionToken: {
    type: DataTypes.STRING(255),
    allowNull: false,
    unique: true,
    comment: 'Unique session token for enrollment'
  },
  enrollmentType: {
    type: DataTypes.ENUM('DEP', 'Manual', 'UserInitiated'),
    allowNull: false
  },
  status: {
    type: DataTypes.ENUM('Initiated', 'InProgress', 'PendingUserAction', 'Completed', 'Failed', 'Expired'),
    defaultValue: 'Initiated'
  },
  deviceUdid: {
    type: DataTypes.STRING(40),
    allowNull: true,
    comment: 'Device UDID when available'
  },
  deviceSerialNumber: {
    type: DataTypes.STRING(20),
    allowNull: true
  },
  tenantId: {
    type: DataTypes.STRING(100),
    allowNull: false,
    defaultValue: 'default'
  },
  profileId: {
    type: DataTypes.UUID,
    allowNull: true,
    comment: 'Reference to enrollment profile used'
  },
  // Session data
  enrollmentData: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Enrollment session data and progress',
    /*
    Example structure:
    {
      "device_info": {
        "udid": "device-udid",
        "serial_number": "serial",
        "model": "iPhone14,2",
        "os_version": "16.0",
        "device_name": "User's iPhone"
      },
      "enrollment_steps": {
        "profile_generated": true,
        "certificate_issued": true,
        "device_contacted": true,
        "mdm_enrolled": false
      },
      "certificates": {
        "identity_cert_id": "cert-uuid",
        "scep_challenge": "challenge-string"
      },
      "dep_data": {
        "profile_uuid": "dep-profile-uuid",
        "assignment_date": "2023-01-01T00:00:00Z"
      },
      "user_info": {
        "enrolling_user": "user@company.com",
        "authentication_method": "oauth2"
      }
    }
    */
  },
  // Authentication and authorization
  enrollingUser: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'User initiating enrollment'
  },
  authenticationMethod: {
    type: DataTypes.STRING(50),
    allowNull: true,
    comment: 'Method used for user authentication'
  },
  isUserAuthenticated: {
    type: DataTypes.BOOLEAN,
    defaultValue: false
  },
  // Timing and attempts
  expiresAt: {
    type: DataTypes.DATE,
    allowNull: false,
    comment: 'Session expiration time'
  },
  attemptCount: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
    comment: 'Number of enrollment attempts'
  },
  maxAttempts: {
    type: DataTypes.INTEGER,
    defaultValue: 3,
    comment: 'Maximum allowed attempts'
  },
  lastAttemptAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  completedAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  // Security and validation
  clientIpAddress: {
    type: DataTypes.INET,
    allowNull: true,
    comment: 'IP address of enrolling client'
  },
  userAgent: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'User agent of enrolling client'
  },
  deviceAttestation: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Device attestation data for security validation'
  },
  // Error tracking
  lastError: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Last error message encountered'
  },
  errorHistory: {
    type: DataTypes.JSON,
    defaultValue: [],
    comment: 'History of errors during enrollment'
  },
  // Progress tracking
  currentStep: {
    type: DataTypes.STRING(100),
    allowNull: true,
    comment: 'Current enrollment step'
  },
  completedSteps: {
    type: DataTypes.JSON,
    defaultValue: [],
    comment: 'Array of completed enrollment steps'
  },
  // Metadata
  sourceUrl: {
    type: DataTypes.STRING(500),
    allowNull: true,
    comment: 'URL that initiated enrollment'
  },
  referrer: {
    type: DataTypes.STRING(500),
    allowNull: true,
    comment: 'HTTP referrer'
  },
  customData: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Custom data for specific enrollment flows'
  }
}, {
  tableName: 'enrollment_sessions',
  timestamps: true,
  indexes: [
    {
      unique: true,
      fields: ['sessionToken']
    },
    {
      fields: ['tenantId']
    },
    {
      fields: ['status']
    },
    {
      fields: ['enrollmentType']
    },
    {
      fields: ['deviceUdid']
    },
    {
      fields: ['deviceSerialNumber']
    },
    {
      fields: ['expiresAt']
    },
    {
      fields: ['enrollingUser']
    }
  ]
});

// Instance methods
EnrollmentSession.prototype.isExpired = function() {
  return new Date() > this.expiresAt;
};

EnrollmentSession.prototype.isActive = function() {
  return ['Initiated', 'InProgress', 'PendingUserAction'].includes(this.status) && !this.isExpired();
};

EnrollmentSession.prototype.canAttempt = function() {
  return this.attemptCount < this.maxAttempts && this.isActive();
};

EnrollmentSession.prototype.recordAttempt = async function(success = false, errorMessage = null) {
  this.attemptCount += 1;
  this.lastAttemptAt = new Date();
  
  if (errorMessage) {
    this.lastError = errorMessage;
    if (!this.errorHistory) this.errorHistory = [];
    this.errorHistory.push({
      timestamp: new Date(),
      error: errorMessage,
      attempt: this.attemptCount
    });
  }
  
  if (success) {
    this.status = 'Completed';
    this.completedAt = new Date();
  } else if (this.attemptCount >= this.maxAttempts) {
    this.status = 'Failed';
  }
  
  return this.save();
};

EnrollmentSession.prototype.updateStep = async function(step, data = {}) {
  this.currentStep = step;
  
  if (!this.completedSteps) this.completedSteps = [];
  if (!this.completedSteps.includes(step)) {
    this.completedSteps.push(step);
  }
  
  if (!this.enrollmentData) this.enrollmentData = {};
  this.enrollmentData = { ...this.enrollmentData, ...data };
  
  return this.save();
};

EnrollmentSession.prototype.markExpired = async function() {
  this.status = 'Expired';
  return this.save();
};

EnrollmentSession.prototype.addDeviceInfo = async function(deviceInfo) {
  if (!this.enrollmentData) this.enrollmentData = {};
  this.enrollmentData.device_info = deviceInfo;
  
  if (deviceInfo.udid) this.deviceUdid = deviceInfo.udid;
  if (deviceInfo.serial_number) this.deviceSerialNumber = deviceInfo.serial_number;
  
  return this.save();
};

EnrollmentSession.prototype.toSafeJSON = function() {
  const safeData = { ...this.toJSON() };
  // Remove sensitive data
  if (safeData.enrollmentData && safeData.enrollmentData.certificates) {
    delete safeData.enrollmentData.certificates.scep_challenge;
  }
  return safeData;
};

// Class methods
EnrollmentSession.findByToken = function(sessionToken) {
  return this.findOne({
    where: { sessionToken }
  });
};

EnrollmentSession.findActiveByDevice = function(deviceUdid, tenantId) {
  return this.findOne({
    where: {
      deviceUdid,
      tenantId,
      status: ['Initiated', 'InProgress', 'PendingUserAction'],
      expiresAt: {
        [database.Sequelize.Op.gt]: new Date()
      }
    },
    order: [['createdAt', 'DESC']]
  });
};

EnrollmentSession.findByTenant = function(tenantId, options = {}) {
  return this.findAll({
    where: { tenantId, ...options.where },
    ...options
  });
};

EnrollmentSession.cleanupExpired = async function() {
  const expiredSessions = await this.findAll({
    where: {
      [database.Sequelize.Op.or]: [
        {
          expiresAt: {
            [database.Sequelize.Op.lt]: new Date()
          }
        },
        {
          status: ['Initiated', 'InProgress', 'PendingUserAction'],
          createdAt: {
            [database.Sequelize.Op.lt]: new Date(Date.now() - 24 * 60 * 60 * 1000) // 24 hours ago
          }
        }
      ]
    }
  });
  
  for (const session of expiredSessions) {
    await session.markExpired();
  }
  
  return expiredSessions.length;
};

module.exports = EnrollmentSession;