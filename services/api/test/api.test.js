const request = require('supertest');
const { Pool } = require('pg');
const Redis = require('redis');

// Mock dependencies
jest.mock('pg');
jest.mock('redis');

describe('MDM API Gateway', () => {
  let app;
  let mockPool;
  let mockRedis;
  
  beforeAll(() => {
    // Mock database
    mockPool = {
      query: jest.fn(),
      end: jest.fn()
    };
    Pool.mockImplementation(() => mockPool);
    
    // Mock Redis
    mockRedis = {
      connect: jest.fn().mockResolvedValue(true),
      lPush: jest.fn().mockResolvedValue(true),
      ping: jest.fn().mockResolvedValue('PONG'),
      quit: jest.fn(),
      on: jest.fn()
    };
    Redis.createClient = jest.fn().mockReturnValue(mockRedis);
    
    // Load app after mocks are set up
    app = require('../server');
  });

  afterAll(async () => {
    await mockPool.end();
    await mockRedis.quit();
  });

  describe('Health Check', () => {
    test('GET /health returns healthy status', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
      
      const response = await request(app)
        .get('/health')
        .expect(200);
      
      expect(response.body).toEqual({
        status: 'healthy',
        service: 'api-gateway',
        timestamp: expect.any(String),
        dependencies: {
          database: 'healthy',
          redis: 'healthy'
        }
      });
    });

    test('GET /health returns unhealthy when database is down', async () => {
      mockPool.query.mockRejectedValueOnce(new Error('Connection failed'));
      
      const response = await request(app)
        .get('/health')
        .expect(503);
      
      expect(response.body).toEqual({
        status: 'unhealthy',
        service: 'api-gateway',
        error: 'Connection failed',
        timestamp: expect.any(String)
      });
    });
  });

  describe('Authentication', () => {
    test('GET /api/v1/devices requires authentication', async () => {
      const response = await request(app)
        .get('/api/v1/devices')
        .expect(401);
      
      expect(response.body).toEqual({ error: 'Authentication required' });
    });

    test('GET /api/v1/devices accepts Bearer token', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ count: '0' }] })
        .mockResolvedValueOnce({ rows: [] });
      
      const response = await request(app)
        .get('/api/v1/devices')
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      
      expect(response.body.success).toBe(true);
    });
  });

  describe('Device Management', () => {
    const mockDevice = {
      device_id: 'test-device-123',
      udid: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      serial_number: 'TEST123456',
      model: 'iPhone 15 Pro',
      platform: 'ios',
      os_version: '17.2.1',
      enrollment_status: 'enrolled',
      enrollment_date: null,
      last_seen: null,
      has_push_token: true,
      compliant: true,
      jailbroken: false,
      encrypted: true,
      passcode_present: true,
      ownership_type: 'corporate',
      created_at: '2025-01-01T00:00:00.000Z',
      updated_at: '2025-01-01T00:00:00.000Z'
    };

    test('GET /api/v1/devices returns device list', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ count: '1' }] })
        .mockResolvedValueOnce({ rows: [mockDevice] });
      
      const response = await request(app)
        .get('/api/v1/devices')
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      
      expect(response.body).toEqual({
        success: true,
        data: {
          devices: [mockDevice],
          pagination: {
            page: 1,
            limit: 20,
            total: 1,
            pages: 1,
            hasNext: false,
            hasPrev: false
          }
        }
      });
    });

    test('GET /api/v1/devices supports pagination', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ count: '50' }] })
        .mockResolvedValueOnce({ rows: Array(10).fill(mockDevice) });
      
      const response = await request(app)
        .get('/api/v1/devices?page=2&limit=10')
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      
      expect(response.body.data.pagination).toEqual({
        page: 2,
        limit: 10,
        total: 50,
        pages: 5,
        hasNext: true,
        hasPrev: true
      });
    });

    test('GET /api/v1/devices supports filtering', async () => {
      mockPool.query
        .mockResolvedValueOnce({ rows: [{ count: '5' }] })
        .mockResolvedValueOnce({ rows: [] });
      
      const response = await request(app)
        .get('/api/v1/devices?status=enrolled&platform=ios&search=iPhone')
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      
      // Verify the query was called with proper filters
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining('enrollment_status = $2'),
        expect.arrayContaining(['enrolled', 'ios', '%iPhone%'])
      );
    });

    test('GET /api/v1/devices/:id returns device details', async () => {
      const deviceWithCommands = {
        ...mockDevice,
        recent_commands: [
          {
            id: 'cmd-123',
            command_type: 'device_lock',
            status: 'completed',
            created_at: '2025-01-01T00:00:00.000Z',
            completed_at: '2025-01-01T00:01:00.000Z'
          }
        ]
      };
      
      mockPool.query.mockResolvedValueOnce({ rows: [deviceWithCommands] });
      
      const response = await request(app)
        .get('/api/v1/devices/test-device-123')
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      
      expect(response.body).toEqual({
        success: true,
        data: deviceWithCommands
      });
    });

    test('GET /api/v1/devices/:id returns 404 for non-existent device', async () => {
      mockPool.query.mockResolvedValueOnce({ rows: [] });
      
      const response = await request(app)
        .get('/api/v1/devices/non-existent')
        .set('Authorization', 'Bearer test-token')
        .expect(404);
      
      expect(response.body).toEqual({ error: 'Device not found' });
    });
  });

  describe('Command Management', () => {
    test('POST /api/v1/devices/:id/commands/lock creates lock command', async () => {
      // Mock device exists with push token
      mockPool.query
        .mockResolvedValueOnce({ 
          rows: [{ id: 'test-device-123', push_token: 'valid-token' }] 
        })
        .mockResolvedValueOnce({ 
          rows: [{ id: 'cmd-123', created_at: '2025-01-01T00:00:00.000Z' }] 
        });
      
      const response = await request(app)
        .post('/api/v1/devices/test-device-123/commands/lock')
        .set('Authorization', 'Bearer test-token')
        .set('Content-Type', 'application/json')
        .send({ message: 'Test lock', phone_number: '+1234567890' })
        .expect(201);
      
      expect(response.body).toEqual({
        success: true,
        data: {
          command_id: 'cmd-123',
          device_id: 'test-device-123',
          command_type: 'device_lock',
          status: 'queued',
          created_at: '2025-01-01T00:00:00.000Z',
          message: 'Lock command has been queued for execution'
        }
      });
      
      // Verify Redis queue was called
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:high',
        expect.stringContaining('device_lock')
      );
    });

    test('POST /api/v1/devices/:id/commands/lock fails without push token', async () => {
      // Mock device exists without push token
      mockPool.query.mockResolvedValueOnce({ 
        rows: [{ id: 'test-device-123', push_token: null }] 
      });
      
      const response = await request(app)
        .post('/api/v1/devices/test-device-123/commands/lock')
        .set('Authorization', 'Bearer test-token')
        .set('Content-Type', 'application/json')
        .send({ message: 'Test lock' })
        .expect(400);
      
      expect(response.body).toEqual({ 
        error: 'Device does not have a valid push token' 
      });
    });

    test('POST /api/v1/devices/:id/commands/wipe creates wipe command', async () => {
      // Mock device exists
      mockPool.query
        .mockResolvedValueOnce({ 
          rows: [{ id: 'test-device-123', push_token: 'valid-token' }] 
        })
        .mockResolvedValueOnce({ 
          rows: [{ id: 'cmd-456', created_at: '2025-01-01T00:00:00.000Z' }] 
        });
      
      const response = await request(app)
        .post('/api/v1/devices/test-device-123/commands/wipe')
        .set('Authorization', 'Bearer test-token')
        .set('Content-Type', 'application/json')
        .send({ 
          preserve_data_plan: false,
          disallow_proximity_setup: true 
        })
        .expect(201);
      
      expect(response.body.data.command_type).toBe('device_wipe');
      expect(response.body.data.status).toBe('queued');
      
      // Verify urgent queue was used
      expect(mockRedis.lPush).toHaveBeenCalledWith(
        'command_queue:urgent',
        expect.stringContaining('device_wipe')
      );
    });

    test('GET /api/v1/commands/:id returns command status', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [{
          id: 'cmd-123',
          device_id: 'test-device-123',
          command_type: 'device_lock',
          status: 'completed',
          created_at: '2025-01-01T00:00:00.000Z',
          completed_at: '2025-01-01T00:01:00.000Z',
          device_name: 'Test iPhone',
          serial_number: 'TEST123456'
        }]
      });
      
      const response = await request(app)
        .get('/api/v1/commands/cmd-123')
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      
      expect(response.body.success).toBe(true);
      expect(response.body.data.command_type).toBe('device_lock');
      expect(response.body.data.status).toBe('completed');
    });
  });

  describe('Statistics', () => {
    test('GET /api/v1/stats returns device and command statistics', async () => {
      mockPool.query
        .mockResolvedValueOnce({
          rows: [{
            total_devices: '100',
            enrolled_devices: '85',
            pending_devices: '15',
            online_devices: '60',
            ios_devices: '70',
            macos_devices: '30'
          }]
        })
        .mockResolvedValueOnce({
          rows: [{
            total_commands: '500',
            queued_commands: '10',
            processing_commands: '5',
            completed_commands: '480',
            failed_commands: '5'
          }]
        });
      
      const response = await request(app)
        .get('/api/v1/stats')
        .set('Authorization', 'Bearer test-token')
        .expect(200);
      
      expect(response.body).toEqual({
        success: true,
        data: {
          devices: {
            total_devices: '100',
            enrolled_devices: '85',
            pending_devices: '15',
            online_devices: '60',
            ios_devices: '70',
            macos_devices: '30'
          },
          commands: {
            total_commands: '500',
            queued_commands: '10',
            processing_commands: '5',
            completed_commands: '480',
            failed_commands: '5'
          },
          timestamp: expect.any(String)
        }
      });
    });
  });

  describe('Error Handling', () => {
    test('Handles database errors gracefully', async () => {
      mockPool.query.mockRejectedValueOnce(new Error('Database connection lost'));
      
      const response = await request(app)
        .get('/api/v1/devices')
        .set('Authorization', 'Bearer test-token')
        .expect(500);
      
      expect(response.body).toEqual({ error: 'Failed to retrieve devices' });
    });

    test('Handles invalid JSON gracefully', async () => {
      const response = await request(app)
        .post('/api/v1/devices/test-device-123/commands/lock')
        .set('Authorization', 'Bearer test-token')
        .set('Content-Type', 'application/json')
        .send('{ invalid json')
        .expect(400);
      
      expect(response.body.error).toBeDefined();
    });
  });
});