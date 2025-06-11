const { DataTypes } = require('sequelize');
const database = require('../config/database');

const Device = database.define('Device', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  udid: {
    type: DataTypes.STRING(40),
    allowNull: false,
    unique: true,
    validate: {
      len: [40, 40], // UDID is exactly 40 characters
      isAlphanumeric: true
    }
  },
  serialNumber: {
    type: DataTypes.STRING(20),
    allowNull: true,
    unique: true
  },
  deviceName: {
    type: DataTypes.STRING(255),
    allowNull: true
  },
  model: {
    type: DataTypes.STRING(100),
    allowNull: true
  },
  modelName: {
    type: DataTypes.STRING(100),
    allowNull: true
  },
  productName: {
    type: DataTypes.STRING(100),
    allowNull: true
  },
  osVersion: {
    type: DataTypes.STRING(20),
    allowNull: true
  },
  buildVersion: {
    type: DataTypes.STRING(20),
    allowNull: true
  },
  deviceType: {
    type: DataTypes.ENUM('iPhone', 'iPad', 'iPod', 'Mac', 'AppleTV', 'AppleWatch', 'Unknown'),
    defaultValue: 'Unknown'
  },
  platform: {
    type: DataTypes.ENUM('iOS', 'iPadOS', 'macOS', 'tvOS', 'watchOS'),
    allowNull: true
  },
  enrollmentMethod: {
    type: DataTypes.ENUM('DEP', 'Manual', 'UserInitiated'),
    allowNull: false
  },
  enrollmentStatus: {
    type: DataTypes.ENUM('Pending', 'InProgress', 'Enrolled', 'Failed', 'Unenrolled'),
    defaultValue: 'Pending'
  },
  lastCheckin: {
    type: DataTypes.DATE,
    allowNull: true
  },
  enrollmentDate: {
    type: DataTypes.DATE,
    allowNull: true
  },
  isSupervised: {
    type: DataTypes.BOOLEAN,
    defaultValue: false
  },
  depProfile: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'DEP enrollment profile data'
  },
  deviceInformation: {
    type: DataTypes.JSON,
    allowNull: true,
    comment: 'Additional device information from MDM queries'
  },
  pushToken: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'APNs push token for the device'
  },
  pushMagic: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'Push magic value for device commands'
  },
  unlockToken: {
    type: DataTypes.TEXT,
    allowNull: true,
    comment: 'Device unlock token (encrypted)'
  },
  tenantId: {
    type: DataTypes.STRING(100),
    allowNull: false,
    defaultValue: 'default',
    comment: 'Multi-tenant isolation'
  },
  assignedUser: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'User assigned to this device'
  },
  organizationUnit: {
    type: DataTypes.STRING(255),
    allowNull: true,
    comment: 'Organizational unit for device grouping'
  },
  tags: {
    type: DataTypes.JSON,
    allowNull: true,
    defaultValue: [],
    comment: 'Device tags for categorization'
  },
  isLost: {
    type: DataTypes.BOOLEAN,
    defaultValue: false
  },
  isWiped: {
    type: DataTypes.BOOLEAN,
    defaultValue: false
  },
  batteryLevel: {
    type: DataTypes.FLOAT,
    allowNull: true,
    validate: {
      min: 0,
      max: 1
    }
  },
  availableCapacity: {
    type: DataTypes.BIGINT,
    allowNull: true,
    comment: 'Available storage in bytes'
  },
  totalCapacity: {
    type: DataTypes.BIGINT,
    allowNull: true,
    comment: 'Total storage in bytes'
  },
  wifiMac: {
    type: DataTypes.STRING(17),
    allowNull: true,
    validate: {
      is: /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/
    }
  },
  bluetoothMac: {
    type: DataTypes.STRING(17),
    allowNull: true,
    validate: {
      is: /^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/
    }
  }
}, {
  tableName: 'devices',
  timestamps: true,
  indexes: [
    {
      unique: true,
      fields: ['udid']
    },
    {
      unique: true,
      fields: ['serialNumber']
    },
    {
      fields: ['tenantId']
    },
    {
      fields: ['enrollmentStatus']
    },
    {
      fields: ['enrollmentMethod']
    },
    {
      fields: ['assignedUser']
    },
    {
      fields: ['lastCheckin']
    }
  ]
});

// Instance methods
Device.prototype.toSafeJSON = function() {
  const safeData = { ...this.toJSON() };
  // Remove sensitive data
  delete safeData.pushToken;
  delete safeData.pushMagic;
  delete safeData.unlockToken;
  return safeData;
};

Device.prototype.isEnrolled = function() {
  return this.enrollmentStatus === 'Enrolled';
};

Device.prototype.needsCheckin = function() {
  if (!this.lastCheckin) return true;
  const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
  return this.lastCheckin < fifteenMinutesAgo;
};

// Class methods
Device.findByUDID = function(udid, tenantId = 'default') {
  return this.findOne({
    where: { udid, tenantId }
  });
};

Device.findBySerialNumber = function(serialNumber, tenantId = 'default') {
  return this.findOne({
    where: { serialNumber, tenantId }
  });
};

Device.findByTenant = function(tenantId, options = {}) {
  return this.findAll({
    where: { tenantId, ...options.where },
    ...options
  });
};

module.exports = Device;