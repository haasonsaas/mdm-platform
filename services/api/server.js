const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yamljs');
const winston = require('winston');
const { Pool } = require('pg');
const Redis = require('redis');

// Configure logging
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console()
  ]
});

const app = express();
const PORT = process.env.PORT || 8080;

// Database connection
const pool = new Pool({
  connectionString: process.env.DB_URL || 'postgres://mdm_user:mdm_password@localhost:5432/mdm_platform',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

// Redis connection
const redis = Redis.createClient({
  url: process.env.REDIS_URL || 'redis://localhost:6379'
});

redis.on('error', (err) => logger.error('Redis Client Error', err));

// Initialize connections
async function initializeConnections() {
  try {
    await redis.connect();
    await pool.query('SELECT NOW()');
    logger.info('Database and Redis connections established');
  } catch (error) {
    logger.error('Failed to initialize connections:', error);
  }
}

initializeConnections();

// Security middleware
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1000, // limit each IP to 1000 requests per windowMs
  message: 'Too many requests from this IP'
});
app.use(limiter);

// Load OpenAPI spec
try {
  const swaggerDocument = YAML.load('../../docs/mdm-api-spec.yaml');
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));
} catch (error) {
  logger.warn('Could not load OpenAPI spec', { error: error.message });
}

// Authentication middleware
const authenticate = async (req, res, next) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    // Verify JWT token and extract tenant info
    // For now, we'll use a simple approach with the test organization
    req.user = { tenantId: '12566368-3df8-449d-8107-132c066b516a', role: 'admin' };
    next();
  } catch (error) {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

// Health check
app.get('/health', async (req, res) => {
  try {
    // Check database
    await pool.query('SELECT 1');
    
    // Check Redis
    await redis.ping();
    
    res.json({ 
      status: 'healthy', 
      service: 'api-gateway',
      timestamp: new Date().toISOString(),
      dependencies: {
        database: 'healthy',
        redis: 'healthy'
      }
    });
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      service: 'api-gateway',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Device Management APIs

// GET /api/v1/devices - List devices with filtering and pagination
app.get('/api/v1/devices', authenticate, async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 20, 
      status, 
      platform, 
      search,
      enrolled_after,
      enrolled_before 
    } = req.query;

    const offset = (page - 1) * limit;
    const tenantId = req.user.tenantId;

    // Build query with filters
    let whereClause = 'WHERE organization_id = $1';
    let queryParams = [tenantId];
    let paramIndex = 2;

    if (status) {
      whereClause += ` AND enrollment_status = $${paramIndex}`;
      queryParams.push(status);
      paramIndex++;
    }

    if (platform) {
      whereClause += ` AND platform = $${paramIndex}`;
      queryParams.push(platform);
      paramIndex++;
    }

    if (search) {
      whereClause += ` AND (device_name ILIKE $${paramIndex} OR serial_number ILIKE $${paramIndex})`;
      queryParams.push(`%${search}%`);
      paramIndex++;
    }

    if (enrolled_after) {
      whereClause += ` AND enrolled_at >= $${paramIndex}`;
      queryParams.push(enrolled_after);
      paramIndex++;
    }

    if (enrolled_before) {
      whereClause += ` AND enrolled_at <= $${paramIndex}`;
      queryParams.push(enrolled_before);
      paramIndex++;
    }

    // Get total count
    const countQuery = `SELECT COUNT(*) FROM mdm.devices ${whereClause}`;
    const countResult = await pool.query(countQuery, queryParams);
    const total = parseInt(countResult.rows[0].count);

    // Get devices with pagination
    const devicesQuery = `
      SELECT 
        id as device_id,
        udid,
        serial_number,
        model,
        platform,
        os_version,
        enrollment_status,
        enrollment_date,
        last_checkin as last_seen,
        push_token IS NOT NULL as has_push_token,
        compliant,
        jailbroken,
        encrypted,
        passcode_present,
        ownership_type,
        created_at,
        updated_at
      FROM mdm.devices 
      ${whereClause}
      ORDER BY last_checkin DESC NULLS LAST, created_at DESC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1}
    `;

    queryParams.push(limit, offset);
    const devicesResult = await pool.query(devicesQuery, queryParams);

    res.json({
      success: true,
      data: {
        devices: devicesResult.rows,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total,
          pages: Math.ceil(total / limit),
          hasNext: (page * limit) < total,
          hasPrev: page > 1
        }
      }
    });
  } catch (error) {
    logger.error('Failed to list devices:', error);
    res.status(500).json({ error: 'Failed to retrieve devices' });
  }
});

// GET /api/v1/devices/:id - Get device details
app.get('/api/v1/devices/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;

    const query = `
      SELECT 
        d.*,
        array_agg(
          json_build_object(
            'id', c.id,
            'command_type', c.command_type,
            'status', c.status,
            'created_at', c.created_at,
            'completed_at', c.completed_at
          ) ORDER BY c.created_at DESC
        ) FILTER (WHERE c.id IS NOT NULL) as recent_commands
      FROM mdm.devices d
      LEFT JOIN mdm.commands c ON d.id = c.device_id AND c.created_at > NOW() - INTERVAL '7 days'
      WHERE d.id = $1 AND d.organization_id = $2
      GROUP BY d.id, d.udid, d.serial_number, d.model, d.platform, d.os_version, d.enrollment_status, d.enrollment_date, d.last_checkin, d.push_token, d.organization_id, d.created_at, d.updated_at, d.compliant, d.jailbroken, d.encrypted, d.passcode_present, d.ownership_type
    `;

    const result = await pool.query(query, [id, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Failed to get device:', error);
    res.status(500).json({ error: 'Failed to retrieve device' });
  }
});

// Command Management APIs

// Import command routes
const { router: commandRouter, initialize: initializeCommands } = require('./routes/commands');

// Initialize command routes with database and Redis connections
initializeCommands(pool, redis);

// Mount command routes
app.use('/api/v1/devices', authenticate, commandRouter);

// POST /api/v1/devices/:id/commands/lock - Lock device
app.post('/api/v1/devices/:id/commands/lock', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { message, phone_number } = req.body;
    const tenantId = req.user.tenantId;

    // Verify device exists and belongs to tenant
    const deviceQuery = 'SELECT id, push_token FROM mdm.devices WHERE id = $1 AND organization_id = $2';
    const deviceResult = await pool.query(deviceQuery, [id, tenantId]);

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    const device = deviceResult.rows[0];

    if (!device.push_token) {
      return res.status(400).json({ error: 'Device does not have a valid push token' });
    }

    // Create command in database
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

    const commandData = {
      message: message || 'Device has been locked by administrator',
      phone_number
    };

    const commandResult = await pool.query(commandQuery, [
      id,
      'device_lock',
      JSON.stringify(commandData),
      'queued',
      'high',
      tenantId,
      req.user.id || 'api-user',
      new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hours from now
    ]);

    const command = commandResult.rows[0];

    // Queue command for processing (Redis)
    await redis.lPush('command_queue:high', JSON.stringify({
      id: command.id,
      device_id: id,
      command_type: 'device_lock',
      command_data: commandData,
      created_at: command.created_at
    }));

    logger.info('Device lock command queued:', {
      commandId: command.id,
      deviceId: id,
      tenantId
    });

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: 'device_lock',
        status: 'queued',
        created_at: command.created_at,
        message: 'Lock command has been queued for execution'
      }
    });
  } catch (error) {
    logger.error('Failed to create lock command:', error);
    res.status(500).json({ error: 'Failed to create lock command' });
  }
});

// POST /api/v1/devices/:id/commands/wipe - Wipe device
app.post('/api/v1/devices/:id/commands/wipe', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { preserve_data_plan = true, disallow_proximity_setup = true } = req.body;
    const tenantId = req.user.tenantId;

    // Verify device exists
    const deviceQuery = 'SELECT id, push_token FROM mdm.devices WHERE id = $1 AND organization_id = $2';
    const deviceResult = await pool.query(deviceQuery, [id, tenantId]);

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Create wipe command
    const commandQuery = `
      INSERT INTO mdm.commands (
        device_id, command_type, command_data, status, priority, organization_id, created_by, expires_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING id, created_at
    `;

    const commandData = {
      preserve_data_plan,
      disallow_proximity_setup
    };

    const commandResult = await pool.query(commandQuery, [
      id, 'device_wipe', JSON.stringify(commandData), 'queued', 'urgent',
      tenantId, req.user.id || 'api-user', 
      new Date(Date.now() + 6 * 60 * 60 * 1000) // 6 hours
    ]);

    const command = commandResult.rows[0];

    // Queue for immediate processing
    await redis.lPush('command_queue:urgent', JSON.stringify({
      id: command.id,
      device_id: id,
      command_type: 'device_wipe',
      command_data: commandData,
      created_at: command.created_at
    }));

    res.status(201).json({
      success: true,
      data: {
        command_id: command.id,
        device_id: id,
        command_type: 'device_wipe',
        status: 'queued',
        created_at: command.created_at,
        message: 'Wipe command has been queued for execution'
      }
    });
  } catch (error) {
    logger.error('Failed to create wipe command:', error);
    res.status(500).json({ error: 'Failed to create wipe command' });
  }
});

// GET /api/v1/commands/:id - Get command status
app.get('/api/v1/commands/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const tenantId = req.user.tenantId;

    const query = `
      SELECT c.*, d.device_name, d.serial_number
      FROM mdm.commands c
      JOIN mdm.devices d ON c.device_id = d.id
      WHERE c.id = $1 AND c.organization_id = $2
    `;

    const result = await pool.query(query, [id, tenantId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Command not found' });
    }

    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Failed to get command:', error);
    res.status(500).json({ error: 'Failed to retrieve command' });
  }
});

// Statistics endpoint
app.get('/api/v1/stats', authenticate, async (req, res) => {
  try {
    const tenantId = req.user.tenantId;

    const statsQuery = `
      SELECT 
        COUNT(*) as total_devices,
        COUNT(*) FILTER (WHERE enrollment_status = 'Enrolled') as enrolled_devices,
        COUNT(*) FILTER (WHERE enrollment_status = 'Pending') as pending_devices,
        COUNT(*) FILTER (WHERE last_seen > NOW() - INTERVAL '1 hour') as online_devices,
        COUNT(*) FILTER (WHERE platform = 'iOS') as ios_devices,
        COUNT(*) FILTER (WHERE platform = 'macOS') as macos_devices
      FROM mdm.devices 
      WHERE organization_id = $1
    `;

    const commandStatsQuery = `
      SELECT 
        COUNT(*) as total_commands,
        COUNT(*) FILTER (WHERE status = 'queued') as queued_commands,
        COUNT(*) FILTER (WHERE status = 'processing') as processing_commands,
        COUNT(*) FILTER (WHERE status = 'completed') as completed_commands,
        COUNT(*) FILTER (WHERE status = 'failed') as failed_commands
      FROM mdm.commands 
      WHERE organization_id = $1 AND created_at > NOW() - INTERVAL '24 hours'
    `;

    const [deviceStats, commandStats] = await Promise.all([
      pool.query(statsQuery, [tenantId]),
      pool.query(commandStatsQuery, [tenantId])
    ]);

    res.json({
      success: true,
      data: {
        devices: deviceStats.rows[0],
        commands: commandStats.rows[0],
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    logger.error('Failed to get stats:', error);
    res.status(500).json({ error: 'Failed to retrieve statistics' });
  }
});

// Error handling
app.use((err, req, res, next) => {
  // Handle JSON parsing errors
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    logger.warn('Invalid JSON in request', { error: err.message });
    return res.status(400).json({ error: 'Invalid JSON format' });
  }
  
  // Handle other errors
  logger.error('Unhandled error', { error: err.message, stack: err.stack });
  res.status(500).json({ error: 'Internal server error' });
});

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');
  await pool.end();
  await redis.quit();
  process.exit(0);
});

app.listen(PORT, () => {
  logger.info(`API Gateway listening on port ${PORT}`);
  logger.info(`API documentation available at http://localhost:${PORT}/api/docs`);
});

module.exports = app;