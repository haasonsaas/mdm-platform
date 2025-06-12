// Mock winston first, before any imports
jest.mock('winston', () => ({
  createLogger: () => ({
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn()
  }),
  format: {
    combine: jest.fn(),
    timestamp: jest.fn(),
    errors: jest.fn(),
    json: jest.fn(() => ({}))
  },
  transports: {
    Console: jest.fn()
  }
}));

const { router: commandRouter, initialize: initializeCommands } = require('../routes/commands');
const express = require('express');
const request = require('supertest');

// Mock dependencies
const mockPool = {
  query: jest.fn()
};

const mockRedis = {
  lPush: jest.fn()
};

describe('MDM Commands Unit Tests', () => {
  let app;
  const TEST_DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';
  const TEST_ORG_ID = '12566368-3df8-449d-8107-132c066b516a';

  beforeEach(() => {
    jest.clearAllMocks();
    
    // Create test app
    app = express();
    app.use(express.json());

    // Mock authenticate middleware
    app.use((req, res, next) => {
      req.user = { tenantId: TEST_ORG_ID, id: 'test-user' };
      next();
    });

    // Initialize and mount command routes
    initializeCommands(mockPool, mockRedis);
    app.use('/api/v1/devices', commandRouter);
  });

  describe('Device Information Command', () => {
    test('POST /api/v1/devices/:id/commands/device_info - Success', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-123', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/device_info`)
        .send({})
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('device_info');
      expect(response.body.data.status).toBe('queued');
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:normal',
        expect.stringContaining('device_info')
      );
    });

    test('Device not found returns 404', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [] });

      const response = await request(app)
        .post(`/api/v1/devices/invalid-device/commands/device_info`)
        .send({})
        .expect(404);

      expect(response.body.error).toContain('Device not found');
    });

    test('Device without push token returns 400', async () => {
      mockPool.query.mockResolvedValueOnce({ 
        rows: [{ id: TEST_DEVICE_ID, push_token: null }] 
      });

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/device_info`)
        .send({})
        .expect(400);

      expect(response.body.error).toContain('Device does not have a valid push token');
    });
  });

  describe('Install Profile Command', () => {
    test('Success with profile data', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-125', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const profileData = {
        PayloadDisplayName: 'Test Profile',
        PayloadIdentifier: 'com.test.profile',
        PayloadType: 'Configuration',
        PayloadVersion: 1
      };

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/install_profile`)
        .send({ profile_data: profileData })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('install_profile');
      
      const queueCall = mockRedis.lPush.mock.calls[0];
      expect(queueCall[0]).toBe('command_queue:normal');
      const queuedData = JSON.parse(queueCall[1]);
      expect(queuedData.command_data.profile_data).toEqual(profileData);
    });

    test('Success with profile ID', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-126', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/install_profile`)
        .send({ profile_id: 'profile-123' })
        .expect(201);

      expect(response.body.success).toBe(true);
      const queuedData = JSON.parse(mockRedis.lPush.mock.calls[0][1]);
      expect(queuedData.command_data.profile_id).toBe('profile-123');
    });

    test('Missing data returns 400', async () => {
      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/install_profile`)
        .send({})
        .expect(400);

      expect(response.body.error).toContain('Either profile_data or profile_id is required');
    });
  });

  describe('Remove Profile Command', () => {
    test('Success', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-127', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/remove_profile`)
        .send({ identifier: 'com.test.profile' })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('remove_profile');
      
      const queuedData = JSON.parse(mockRedis.lPush.mock.calls[0][1]);
      expect(queuedData.command_data.identifier).toBe('com.test.profile');
    });

    test('Missing identifier returns 400', async () => {
      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/remove_profile`)
        .send({})
        .expect(400);

      expect(response.body.error).toContain('Profile identifier is required');
    });
  });

  describe('App Management Commands', () => {
    test('Install app from App Store', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-128', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/install_app`)
        .send({ 
          app_store_id: '123456789',
          management_flags: 1,
          configuration: { key: 'value' }
        })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('install_app');
      
      const queuedData = JSON.parse(mockRedis.lPush.mock.calls[0][1]);
      expect(queuedData.command_data.app_store_id).toBe('123456789');
    });

    test('Remove app', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-130', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/remove_app`)
        .send({ bundle_identifier: 'com.example.app' })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('remove_app');
      
      const queuedData = JSON.parse(mockRedis.lPush.mock.calls[0][1]);
      expect(queuedData.command_data.bundle_identifier).toBe('com.example.app');
    });
  });

  describe('Lost Mode Commands', () => {
    test('Enable lost mode', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-132', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/enable_lost_mode`)
        .send({ 
          message: 'This device is lost',
          phone_number: '+1234567890',
          footnote: 'Please return to IT'
        })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('enable_lost_mode');
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:urgent',
        expect.stringContaining('enable_lost_mode')
      );
    });

    test('Disable lost mode', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-133', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/disable_lost_mode`)
        .send({})
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('disable_lost_mode');
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:high',
        expect.stringContaining('disable_lost_mode')
      );
    });
  });

  describe('Command Priority', () => {
    test('Device wipe uses urgent priority', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-140', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/device_wipe`)
        .send({ preserve_data_plan: true })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:urgent',
        expect.any(String)
      );
    });

    test('Clear passcode uses high priority', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-141', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/clear_passcode`)
        .send({})
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:high',
        expect.any(String)
      );
    });

    test('Installed apps query uses low priority', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-142', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockResolvedValue(1);

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/installed_apps`)
        .send({ managed_apps_only: true })
        .expect(201);

      expect(response.body.success).toBe(true);
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:normal',
        expect.any(String)
      );
    });
  });

  describe('Error Handling', () => {
    test('Handles database errors gracefully', async () => {
      mockPool.query.mockRejectedValue(new Error('Database connection failed'));

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/device_info`)
        .send({})
        .expect(400);

      expect(response.body.error).toBeDefined();
    });

    test('Handles Redis errors gracefully', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ id: TEST_DEVICE_ID, push_token: 'test-token' }] })
        .mockResolvedValueOnce({ 
          rows: [{ 
            id: 'cmd-139', 
            created_at: new Date().toISOString() 
          }] 
        });

      mockRedis.lPush.mockRejectedValue(new Error('Redis connection failed'));

      const response = await request(app)
        .post(`/api/v1/devices/${TEST_DEVICE_ID}/commands/device_info`)
        .send({})
        .expect(400);

      expect(response.body.error).toBeDefined();
    });
  });
});