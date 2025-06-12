const express = require('express');
const router = express.Router();
const { Pool } = require('pg');
const Redis = require('redis');
const winston = require('winston');

// Create logger if not provided by parent
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.json(),
  transports: [new winston.transports.Console()]
});

// Database and Redis connections from parent app
let pool;
let redis;

// Initialize connections
function initialize(dbPool, redisClient) {
  pool = dbPool;
  redis = redisClient;
}

// MDM Command Types
const MDM_COMMANDS = {
  // Device Management
  DEVICE_LOCK: 'device_lock',
  DEVICE_WIPE: 'device_wipe',
  CLEAR_PASSCODE: 'clear_passcode',
  DEVICE_INFO: 'device_info',
  INSTALLED_APPS: 'installed_apps',
  RESTART_DEVICE: 'restart_device',
  SHUTDOWN_DEVICE: 'shutdown_device',
  
  // Lost Mode
  ENABLE_LOST_MODE: 'enable_lost_mode',
  DISABLE_LOST_MODE: 'disable_lost_mode',
  PLAY_SOUND: 'play_sound',
  
  // Profile Management
  INSTALL_PROFILE: 'install_profile',
  REMOVE_PROFILE: 'remove_profile',
  
  // App Management
  INSTALL_APP: 'install_app',
  REMOVE_APP: 'remove_app',
  
  // Restrictions
  RESTRICTIONS: 'restrictions',
  
  // OS Updates
  OS_UPDATE: 'os_update',
  OS_UPDATE_STATUS: 'os_update_status'
};

// Helper function to create command
async function createCommand(deviceId, commandType, commandData, priority, tenantId, userId, expiresIn = 86400000) {
  const commandQuery = `
    INSERT INTO mdm.commands (
      device_id, 
      command_type, 
      command_data, 
      status, 
      priority, 
      organization_id, 
      created_by,
      expires_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id, created_at
  `;

  const result = await pool.query(commandQuery, [
    deviceId,
    commandType,
    JSON.stringify(commandData),
    'queued',
    priority,
    tenantId,
    userId,
    new Date(Date.now() + expiresIn)
  ]);

  const command = result.rows[0];

  // Queue command for processing
  const queueName = priority === 'urgent' ? 'command_queue:urgent' : 
                    priority === 'high' ? 'command_queue:high' : 
                    'command_queue:normal';
  
  await redis.lPush(queueName, JSON.stringify({
    id: command.id,
    device_id: deviceId,
    command_type: commandType,
    command_data: commandData,
    created_at: command.created_at
  }));

  return command;
}

// Verify device exists and has push token
async function verifyDevice(deviceId, tenantId) {
  const deviceQuery = 'SELECT id, push_token FROM mdm.devices WHERE id = $1 AND organization_id = $2';
  const deviceResult = await pool.query(deviceQuery, [deviceId, tenantId]);

  if (deviceResult.rows.length === 0) {
    throw new Error('Device not found');
  }

  const device = deviceResult.rows[0];
  if (!device.push_token) {
    throw new Error('Device does not have a valid push token');
  }

  return device;
}

// Device Information
router.post('/:id/commands/device_info', async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.DEVICE_INFO,
      {},
      'normal',
      tenantId,
      req.user.id || 'api-user',
      3600000 // 1 hour
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.DEVICE_INFO,
        status: 'queued',
        created_at: command.created_at,
        message: 'Device information request has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create device info command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Clear Passcode
router.post('/:id/commands/clear_passcode', async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.CLEAR_PASSCODE,
      {},
      'high',
      tenantId,
      req.user.id || 'api-user'
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.CLEAR_PASSCODE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Clear passcode command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create clear passcode command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Install Profile
router.post('/:id/commands/install_profile', async (req, res) => {
  try {
    const { id } = req.params;
    const { profile_data, profile_id } = req.body;
    const tenantId = req.user.tenantId;

    if (!profile_data && !profile_id) {
      return res.status(400).json({ 
        error: 'Either profile_data or profile_id is required' 
      });
    }

    await verifyDevice(id, tenantId);

    const commandData = profile_id ? 
      { profile_id } : 
      { profile_data };

    const command = await createCommand(
      id,
      MDM_COMMANDS.INSTALL_PROFILE,
      commandData,
      'normal',
      tenantId,
      req.user.id || 'api-user'
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.INSTALL_PROFILE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Install profile command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create install profile command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Remove Profile
router.post('/:id/commands/remove_profile', async (req, res) => {
  try {
    const { id } = req.params;
    const { identifier } = req.body;
    const tenantId = req.user.tenantId;

    if (!identifier) {
      return res.status(400).json({ 
        error: 'Profile identifier is required' 
      });
    }

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.REMOVE_PROFILE,
      { identifier },
      'normal',
      tenantId,
      req.user.id || 'api-user'
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.REMOVE_PROFILE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Remove profile command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create remove profile command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Install App
router.post('/:id/commands/install_app', async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      app_store_id, 
      manifest_url, 
      management_flags,
      configuration 
    } = req.body;
    const tenantId = req.user.tenantId;

    if (!app_store_id && !manifest_url) {
      return res.status(400).json({ 
        error: 'Either app_store_id or manifest_url is required' 
      });
    }

    await verifyDevice(id, tenantId);

    const commandData = {
      app_store_id,
      manifest_url,
      management_flags: management_flags || 1, // 1 = prevent backup
      configuration
    };

    const command = await createCommand(
      id,
      MDM_COMMANDS.INSTALL_APP,
      commandData,
      'normal',
      tenantId,
      req.user.id || 'api-user',
      7200000 // 2 hours for app installation
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.INSTALL_APP,
        status: 'queued',
        created_at: command.created_at,
        message: 'Install app command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create install app command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Remove App
router.post('/:id/commands/remove_app', async (req, res) => {
  try {
    const { id } = req.params;
    const { bundle_identifier } = req.body;
    const tenantId = req.user.tenantId;

    if (!bundle_identifier) {
      return res.status(400).json({ 
        error: 'Bundle identifier is required' 
      });
    }

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.REMOVE_APP,
      { bundle_identifier },
      'normal',
      tenantId,
      req.user.id || 'api-user'
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.REMOVE_APP,
        status: 'queued',
        created_at: command.created_at,
        message: 'Remove app command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create remove app command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Restrictions
router.post('/:id/commands/restrictions', async (req, res) => {
  try {
    const { id } = req.params;
    const { restrictions } = req.body;
    const tenantId = req.user.tenantId;

    if (!restrictions || typeof restrictions !== 'object') {
      return res.status(400).json({ 
        error: 'Restrictions object is required' 
      });
    }

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.RESTRICTIONS,
      { restrictions },
      'normal',
      tenantId,
      req.user.id || 'api-user'
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.RESTRICTIONS,
        status: 'queued',
        created_at: command.created_at,
        message: 'Restrictions command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create restrictions command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Enable Lost Mode
router.post('/:id/commands/enable_lost_mode', async (req, res) => {
  try {
    const { id } = req.params;
    const { message, phone_number, footnote } = req.body;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const commandData = {
      message: message || 'This device has been lost. Please return to owner.',
      phone_number,
      footnote
    };

    const command = await createCommand(
      id,
      MDM_COMMANDS.ENABLE_LOST_MODE,
      commandData,
      'urgent',
      tenantId,
      req.user.id || 'api-user'
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.ENABLE_LOST_MODE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Enable lost mode command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create enable lost mode command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Disable Lost Mode
router.post('/:id/commands/disable_lost_mode', async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.DISABLE_LOST_MODE,
      {},
      'high',
      tenantId,
      req.user.id || 'api-user'
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.DISABLE_LOST_MODE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Disable lost mode command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create disable lost mode command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Restart Device
router.post('/:id/commands/restart', async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.RESTART_DEVICE,
      {},
      'normal',
      tenantId,
      req.user.id || 'api-user',
      1800000 // 30 minutes
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.RESTART_DEVICE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Restart device command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create restart command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Shutdown Device
router.post('/:id/commands/shutdown', async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const command = await createCommand(
      id,
      MDM_COMMANDS.SHUTDOWN_DEVICE,
      {},
      'normal',
      tenantId,
      req.user.id || 'api-user',
      1800000 // 30 minutes
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.SHUTDOWN_DEVICE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Shutdown device command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create shutdown command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// OS Update
router.post('/:id/commands/os_update', async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      product_key,
      install_action = 'Default',
      max_user_deferrals,
      priority = 'Low'
    } = req.body;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const commandData = {
      product_key,
      install_action,
      max_user_deferrals,
      priority
    };

    const command = await createCommand(
      id,
      MDM_COMMANDS.OS_UPDATE,
      commandData,
      'normal',
      tenantId,
      req.user.id || 'api-user',
      86400000 * 7 // 7 days for OS updates
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.OS_UPDATE,
        status: 'queued',
        created_at: command.created_at,
        message: 'OS update command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create OS update command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Device Wipe
router.post('/:id/commands/device_wipe', async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      preserve_data_plan = true, 
      disallow_proximity_setup = true 
    } = req.body;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const commandData = {
      preserve_data_plan,
      disallow_proximity_setup
    };

    const command = await createCommand(
      id,
      MDM_COMMANDS.DEVICE_WIPE,
      commandData,
      'urgent',
      tenantId,
      req.user.id || 'api-user',
      21600000 // 6 hours
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.DEVICE_WIPE,
        status: 'queued',
        created_at: command.created_at,
        message: 'Device wipe command has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create device wipe command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

// Get Installed Apps
router.post('/:id/commands/installed_apps', async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      managed_apps_only = false,
      include_metadata = true 
    } = req.body;
    const tenantId = req.user.tenantId;

    await verifyDevice(id, tenantId);

    const commandData = {
      managed_apps_only,
      include_metadata
    };

    const command = await createCommand(
      id,
      MDM_COMMANDS.INSTALLED_APPS,
      commandData,
      'normal',
      tenantId,
      req.user.id || 'api-user',
      3600000 // 1 hour
    );

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: MDM_COMMANDS.INSTALLED_APPS,
        status: 'queued',
        created_at: command.created_at,
        message: 'Installed apps query has been queued'
      }
    });
  } catch (error) {
    logger.error('Failed to create installed apps command:', error);
    res.status(error.message.includes('not found') ? 404 : 400)
      .json({ error: error.message });
  }
});

module.exports = { router, initialize };