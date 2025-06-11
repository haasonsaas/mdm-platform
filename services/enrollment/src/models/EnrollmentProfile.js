const { DataTypes } = require('sequelize');
const database = require('../config/database');

const EnrollmentProfile = database.define('EnrollmentProfile', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  name: {
    type: DataTypes.STRING(255),
    allowNull: false,
    comment: 'Human-readable profile name'
  },
  profileType: {
    type: DataTypes.ENUM('DEP', 'Manual'),
    allowNull: false
  },
  isDefault: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    comment: 'Whether this is the default profile for the tenant'
  },
  tenantId: {
    type: DataTypes.STRING(100),
    allowNull: false,
    defaultValue: 'default'
  },
  // DEP/ADE Profile Configuration
  depConfiguration: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'DEP profile configuration',
    /*
    Example structure:
    {
      "profile_name": "Corporate iOS Profile",
      "url": "https://mdm.company.com/enroll",
      "allow_pairing": false,
      "is_supervised": true,
      "is_multi_user": false,
      "is_mandatory": true,
      "await_device_configured": true,
      "is_mdm_removable": false,
      "support_phone_number": "+1-555-0123",
      "support_email_address": "support@company.com",
      "org_magic": "company_magic_string",
      "anchor_certs": [],
      "supervising_host_certs": [],
      "skip_setup_items": [
        "Passcode", "Biometric", "Payment", "Zoom", "Restore",
        "SIMSetup", "Android", "AppleID", "Terms", "Siri",
        "DisplayTone", "ScreenTime", "SoftwareUpdate", "WatchMigration",
        "OnBoarding", "TVProviderSignIn", "HomeButtonSensitivity",
        "CloudStorage", "ScreenSaver", "TapToSetup", "Keyboard",
        "PreferredLanguage", "SpokenLanguage", "AccessibilityAppearance",
        "Welcome", "UpdateCompleted", "ExpressLanguage", "PreferredLanguage",
        "DataAndPrivacy", "FileVault", "iCloudDiagnostics", "iCloudStorageOptimization",
        "Registration", "Restore", "ScreenSaver", "Siri", "TouchIDForUnlock",
        "Zoom", "CloudStorage", "ScreenTime"
      ]
    }
    */
  },
  // Manual Enrollment Configuration
  mobileConfigTemplate: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Mobile config template for manual enrollment',
    /*
    Example structure:
    {
      "PayloadIdentifier": "com.company.mdm.enrollment",
      "PayloadUUID": "generated-uuid",
      "PayloadType": "Configuration",
      "PayloadVersion": 1,
      "PayloadDisplayName": "Company MDM Enrollment",
      "PayloadDescription": "Enrolls device into Company MDM",
      "PayloadOrganization": "Company Name",
      "PayloadContent": [
        {
          "PayloadType": "com.apple.mdm",
          "PayloadIdentifier": "com.company.mdm.mdm",
          "PayloadUUID": "mdm-payload-uuid",
          "PayloadDisplayName": "Mobile Device Management",
          "PayloadDescription": "Configures Mobile Device Management",
          "PayloadVersion": 1,
          "PayloadOrganization": "Company Name",
          "IdentityCertificateUUID": "identity-cert-uuid",
          "Topic": "com.apple.mgmt.External.your-topic",
          "ServerURL": "https://mdm.company.com/mdm",
          "ServerCapabilities": ["com.apple.mdm.per-user-connections"],
          "SignMessage": true,
          "CheckInURL": "https://mdm.company.com/checkin",
          "CheckOutWhenRemoved": true,
          "AccessRights": 8191
        }
      ]
    }
    */
  },
  // Security Settings
  requireDeviceAttestation: {
    type: DataTypes.BOOLEAN,
    defaultValue: true,
    comment: 'Require device attestation during enrollment'
  },
  allowedDeviceTypes: {
    type: DataTypes.JSON,
    defaultValue: ['iPhone', 'iPad', 'Mac'],
    comment: 'Array of allowed device types'
  },
  minimumOSVersion: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Minimum OS versions required for enrollment',
    /*
    Example:
    {
      "iOS": "15.0",
      "iPadOS": "15.0", 
      "macOS": "12.0"
    }
    */
  },
  // Enrollment Restrictions
  maxEnrollmentAttempts: {
    type: DataTypes.INTEGER,
    defaultValue: 3,
    comment: 'Maximum enrollment attempts before blocking'
  },
  enrollmentTimeoutMinutes: {
    type: DataTypes.INTEGER,
    defaultValue: 30,
    comment: 'Enrollment session timeout in minutes'
  },
  requireUserAuthentication: {
    type: DataTypes.BOOLEAN,
    defaultValue: false,
    comment: 'Require user authentication before enrollment'
  },
  allowedUsers: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Array of allowed users/emails for this profile'
  },
  // Certificate Configuration
  signingCertificateId: {
    type: DataTypes.UUID,
    allowNull: true,
    comment: 'Reference to signing certificate'
  },
  identityCertificateTemplate: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Template for generating identity certificates'
  },
  // Webhook Configuration
  enrollmentWebhookUrl: {
    type: DataTypes.STRING(500),
    allowNull: true,
    comment: 'Webhook URL to call on enrollment events'
  },
  webhookSecret: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'Secret for webhook authentication'
  },
  // Status and Metadata
  isActive: {
    type: DataTypes.BOOLEAN,
    defaultValue: true
  },
  enrollmentCount: {
    type: DataTypes.INTEGER,
    defaultValue: 0,
    comment: 'Total devices enrolled with this profile'
  },
  lastUsed: {
    type: DataTypes.DATE,
    allowNull: true,
    comment: 'Last time this profile was used for enrollment'
  },
  description: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  tags: {
    type: DataTypes.JSON,
    defaultValue: [],
    comment: 'Tags for categorization'
  }
}, {
  tableName: 'enrollment_profiles',
  timestamps: true,
  indexes: [
    {
      fields: ['tenantId']
    },
    {
      fields: ['profileType']
    },
    {
      fields: ['isActive']
    },
    {
      fields: ['isDefault', 'tenantId'],
      unique: true,
      where: {
        isDefault: true
      }
    }
  ]
});

// Instance methods
EnrollmentProfile.prototype.incrementEnrollmentCount = async function() {
  this.enrollmentCount += 1;
  this.lastUsed = new Date();
  return this.save();
};

EnrollmentProfile.prototype.validateForDevice = function(deviceInfo) {
  // Check device type
  if (!this.allowedDeviceTypes.includes(deviceInfo.deviceType)) {
    return {
      valid: false,
      reason: `Device type ${deviceInfo.deviceType} not allowed for this profile`
    };
  }

  // Check OS version if specified
  if (this.minimumOSVersion && deviceInfo.platform && deviceInfo.osVersion) {
    const minVersion = this.minimumOSVersion[deviceInfo.platform];
    if (minVersion && this.compareVersions(deviceInfo.osVersion, minVersion) < 0) {
      return {
        valid: false,
        reason: `OS version ${deviceInfo.osVersion} below minimum required ${minVersion}`
      };
    }
  }

  // Check user restrictions
  if (this.allowedUsers && this.allowedUsers.length > 0 && deviceInfo.enrollingUser) {
    if (!this.allowedUsers.includes(deviceInfo.enrollingUser)) {
      return {
        valid: false,
        reason: `User ${deviceInfo.enrollingUser} not authorized for this profile`
      };
    }
  }

  return { valid: true };
};

EnrollmentProfile.prototype.compareVersions = function(version1, version2) {
  const parts1 = version1.split('.').map(Number);
  const parts2 = version2.split('.').map(Number);
  const maxLength = Math.max(parts1.length, parts2.length);
  
  for (let i = 0; i < maxLength; i++) {
    const part1 = parts1[i] || 0;
    const part2 = parts2[i] || 0;
    
    if (part1 < part2) return -1;
    if (part1 > part2) return 1;
  }
  
  return 0;
};

// Class methods
EnrollmentProfile.findDefaultForTenant = function(tenantId, profileType = null) {
  const where = { tenantId, isDefault: true, isActive: true };
  if (profileType) {
    where.profileType = profileType;
  }
  
  return this.findOne({ where });
};

EnrollmentProfile.findByTenant = function(tenantId, options = {}) {
  return this.findAll({
    where: { tenantId, ...options.where },
    ...options
  });
};

module.exports = EnrollmentProfile;