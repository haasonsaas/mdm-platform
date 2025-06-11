const { Sequelize } = require('sequelize');
const path = require('path');
const logger = require('../utils/logger');

let sequelize;

// Database configuration based on environment
const dbConfig = {
  dialect: process.env.DB_TYPE || 'sqlite',
  logging: process.env.NODE_ENV === 'development' ? 
    (msg) => logger.debug(msg) : false,
  
  // Connection pool configuration
  pool: {
    max: parseInt(process.env.DB_POOL_MAX) || 10,
    min: parseInt(process.env.DB_POOL_MIN) || 0,
    acquire: parseInt(process.env.DB_POOL_ACQUIRE) || 30000,
    idle: parseInt(process.env.DB_POOL_IDLE) || 10000
  },

  // SQLite specific options
  storage: process.env.DB_FILE || path.join(__dirname, '../../database/enrollment.db'),

  // Security and performance options
  define: {
    timestamps: true,
    underscored: false,
    freezeTableName: true,
    charset: 'utf8mb4',
    collate: 'utf8mb4_unicode_ci'
  },

  // Retry configuration
  retry: {
    match: [
      /SQLITE_BUSY/,
      /SQLITE_LOCKED/,
      /database is locked/,
      /connection error/
    ],
    max: 3
  }
};

// Configure database based on type
switch (dbConfig.dialect) {
  case 'sqlite':
    // Ensure database directory exists
    const fs = require('fs');
    const dbDir = path.dirname(dbConfig.storage);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    
    sequelize = new Sequelize({
      ...dbConfig,
      dialectOptions: {
        // Enable foreign keys in SQLite
        flags: 
          parseInt(process.env.SQLITE_OPEN_READWRITE) || 
          require('sqlite3').OPEN_READWRITE | 
          require('sqlite3').OPEN_CREATE,
      }
    });
    break;

  case 'postgres':
    sequelize = new Sequelize(
      process.env.DB_NAME || 'mdm_enrollment',
      process.env.DB_USER || 'mdm_user',
      process.env.DB_PASSWORD || '',
      {
        ...dbConfig,
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT) || 5432,
        dialectOptions: {
          ssl: process.env.DB_SSL === 'true' ? {
            require: true,
            rejectUnauthorized: false
          } : false
        }
      }
    );
    break;

  case 'mysql':
  case 'mariadb':
    sequelize = new Sequelize(
      process.env.DB_NAME || 'mdm_enrollment',
      process.env.DB_USER || 'mdm_user',
      process.env.DB_PASSWORD || '',
      {
        ...dbConfig,
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT) || 3306,
        dialectOptions: {
          charset: 'utf8mb4'
        }
      }
    );
    break;

  default:
    throw new Error(`Unsupported database dialect: ${dbConfig.dialect}`);
}

// Database connection hooks
sequelize.addHook('beforeConnect', (config) => {
  logger.debug('Establishing database connection...');
});

sequelize.addHook('afterConnect', (connection, config) => {
  logger.debug('Database connection established');
  
  // Enable foreign key constraints for SQLite
  if (config.dialect === 'sqlite') {
    return connection.run('PRAGMA foreign_keys = ON;');
  }
});

sequelize.addHook('beforeDisconnect', (connection) => {
  logger.debug('Disconnecting from database...');
});

// Error handling
sequelize.addHook('beforeQuery', (options, query) => {
  if (process.env.NODE_ENV === 'development') {
    logger.debug('Executing query:', {
      sql: options.sql,
      bind: options.bind
    });
  }
});

// Test database connection
async function testConnection() {
  try {
    await sequelize.authenticate();
    logger.info('Database connection established successfully');
    
    // Log database info
    const dialect = sequelize.getDialect();
    const version = await sequelize.databaseVersion();
    logger.info(`Connected to ${dialect} database version ${version}`);
    
    return true;
  } catch (error) {
    logger.error('Unable to connect to database:', error);
    throw error;
  }
}

// Initialize database with retry logic
async function initializeDatabase(retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await testConnection();
      
      // Create database schema if it doesn't exist
      if (process.env.NODE_ENV !== 'production') {
        await sequelize.sync({ alter: true });
        logger.info('Database schema synchronized');
      }
      
      return sequelize;
    } catch (error) {
      logger.warn(`Database connection attempt ${attempt} failed:`, error.message);
      
      if (attempt === retries) {
        logger.error('All database connection attempts failed');
        throw error;
      }
      
      // Wait before retry (exponential backoff)
      const delay = Math.pow(2, attempt) * 1000;
      logger.info(`Retrying database connection in ${delay}ms...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

// Graceful shutdown
async function closeDatabase() {
  try {
    await sequelize.close();
    logger.info('Database connection closed');
  } catch (error) {
    logger.error('Error closing database connection:', error);
    throw error;
  }
}

// Health check
async function healthCheck() {
  try {
    await sequelize.authenticate();
    return {
      status: 'healthy',
      dialect: sequelize.getDialect(),
      pool: {
        size: sequelize.connectionManager.pool.size,
        used: sequelize.connectionManager.pool.used,
        waiting: sequelize.connectionManager.pool.pending
      }
    };
  } catch (error) {
    return {
      status: 'unhealthy',
      error: error.message
    };
  }
}

// Database utilities
const dbUtils = {
  /**
   * Execute raw SQL query
   */
  async query(sql, options = {}) {
    try {
      return await sequelize.query(sql, {
        type: Sequelize.QueryTypes.SELECT,
        ...options
      });
    } catch (error) {
      logger.error('Raw query failed:', error);
      throw error;
    }
  },

  /**
   * Start database transaction
   */
  async transaction() {
    return await sequelize.transaction();
  },

  /**
   * Get database statistics
   */
  async getStats() {
    const stats = {
      dialect: sequelize.getDialect(),
      version: await sequelize.databaseVersion(),
      pool: {
        size: sequelize.connectionManager.pool.size,
        used: sequelize.connectionManager.pool.used,
        waiting: sequelize.connectionManager.pool.pending
      }
    };

    if (sequelize.getDialect() === 'sqlite') {
      try {
        const [result] = await sequelize.query('PRAGMA database_list;');
        stats.databases = result;
      } catch (error) {
        logger.warn('Failed to get SQLite database list:', error);
      }
    }

    return stats;
  },

  /**
   * Backup database (SQLite only)
   */
  async backup(backupPath) {
    if (sequelize.getDialect() !== 'sqlite') {
      throw new Error('Backup is only supported for SQLite databases');
    }

    const fs = require('fs');
    const sourcePath = dbConfig.storage;
    
    try {
      fs.copyFileSync(sourcePath, backupPath);
      logger.info(`Database backed up to: ${backupPath}`);
      return { success: true, backupPath };
    } catch (error) {
      logger.error('Database backup failed:', error);
      throw error;
    }
  }
};

// Export database instance and utilities
module.exports = sequelize;
module.exports.sequelize = sequelize;
module.exports.Sequelize = Sequelize;
module.exports.initializeDatabase = initializeDatabase;
module.exports.testConnection = testConnection;
module.exports.closeDatabase = closeDatabase;
module.exports.healthCheck = healthCheck;
module.exports.utils = dbUtils;