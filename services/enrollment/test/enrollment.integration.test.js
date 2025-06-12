const request = require('supertest');
const app = require('../src/app');
const Device = require('../src/models/Device');
const EnrollmentSession = require('../src/models/EnrollmentSession');
const enrollmentService = require('../src/services/enrollmentService');

describe('Enrollment Service Integration Tests', () => {
  let testSession;
  const testOrgId = '12566368-3df8-449d-8107-132c066b516a';

  beforeEach(async () => {
    // Clear test data
    await Device.destroy({ where: { tenantId: testOrgId }, force: true });
    await EnrollmentSession.destroy({ where: { tenantId: testOrgId }, force: true });
  });

  describe('DEP Enrollment Flow', () => {
    test('Complete DEP enrollment flow', async () => {
      // Step 1: Initiate DEP enrollment
      const initiateResponse = await request(app)
        .post('/api/v1/enrollment/dep/initiate')
        .set('X-Tenant-ID', testOrgId)
        .send({
          serialNumber: 'DEP123456789',
          deviceName: 'Test iPhone',
          model: 'iPhone 15 Pro',
          deviceType: 'iPhone'
        })
        .expect(201);

      expect(initiateResponse.body.success).toBe(true);
      expect(initiateResponse.body.data.sessionToken).toBeDefined();
      expect(initiateResponse.body.data.enrollmentUrl).toBeDefined();
      
      const sessionToken = initiateResponse.body.data.sessionToken;

      // Step 2: Submit device information
      const deviceInfoResponse = await request(app)
        .post('/enroll/device-info')
        .send({
          sessionToken,
          udid: 'DEP-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          serialNumber: 'DEP123456789',
          deviceName: 'Test iPhone',
          model: 'iPhone 15 Pro',
          osVersion: '17.2.1',
          platform: 'iOS'
        })
        .expect(200);

      expect(deviceInfoResponse.body.success).toBe(true);
      expect(deviceInfoResponse.body.data.nextStep).toBe('generate_config');

      // Step 3: Generate configuration profile
      const configResponse = await request(app)
        .get(`/enroll/config/${sessionToken}`)
        .expect(200);

      expect(configResponse.headers['content-type']).toContain('application/x-apple-aspen-config');
      expect(configResponse.body).toBeDefined();

      // Step 4: MDM Check-in
      const checkinResponse = await request(app)
        .post('/enroll/mdm-checkin')
        .send({
          sessionToken,
          token: 'fake-push-token-12345',
          pushMagic: 'fake-push-magic-67890'
        })
        .expect(200);

      expect(checkinResponse.body.success).toBe(true);
      expect(checkinResponse.body.data.status).toBe('Completed');

      // Verify device is enrolled
      const device = await Device.findOne({ 
        where: { 
          serialNumber: 'DEP123456789',
          tenantId: testOrgId 
        }
      });

      expect(device).toBeDefined();
      expect(device.enrollmentStatus).toBe('Enrolled');
      expect(device.enrollmentMethod).toBe('DEP');
      expect(device.pushToken).toBe('fake-push-token-12345');
    });

    test('DEP enrollment with invalid session token fails', async () => {
      const response = await request(app)
        .post('/enroll/device-info')
        .send({
          sessionToken: 'invalid-token',
          udid: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          serialNumber: 'TEST123456'
        })
        .expect(400);

      expect(response.body.error).toContain('Invalid or expired enrollment session');
    });

    test('DEP enrollment expires after timeout', async () => {
      // Create expired session
      const expiredSession = await EnrollmentSession.create({
        tenantId: testOrgId,
        sessionToken: enrollmentService.generateSessionToken(),
        enrollmentType: 'DEP',
        status: 'Initiated',
        deviceInfo: { serialNumber: 'EXPIRED123' },
        expiresAt: new Date(Date.now() - 1000) // Already expired
      });

      const response = await request(app)
        .get(`/enroll/dep?session=${expiredSession.sessionToken}`)
        .expect(404);

      expect(response.body.error).toContain('Invalid or expired enrollment session');
    });
  });

  describe('Manual Enrollment Flow', () => {
    test('Complete manual enrollment flow', async () => {
      // Step 1: Initiate manual enrollment
      const initiateResponse = await request(app)
        .post('/api/v1/enrollment/manual/initiate')
        .set('X-Tenant-ID', testOrgId)
        .send({
          email: 'test@company.com',
          authenticated: true
        })
        .expect(201);

      expect(initiateResponse.body.success).toBe(true);
      const sessionToken = initiateResponse.body.data.sessionToken;

      // Step 2: Access enrollment page
      const enrollPageResponse = await request(app)
        .get(`/enroll/manual?session=${sessionToken}`)
        .expect(200);

      expect(enrollPageResponse.body.enrollmentType).toBe('Manual');
      expect(enrollPageResponse.body.nextStep).toBe('device_info');

      // Step 3: Download configuration profile
      const configResponse = await request(app)
        .get(`/enroll/config/${sessionToken}`)
        .expect(200);

      expect(configResponse.headers['content-type']).toContain('application/x-apple-aspen-config');
      
      // Verify profile contains correct payload
      const profileContent = configResponse.text;
      expect(profileContent).toContain('PayloadType');
      expect(profileContent).toContain('com.apple.security.scep');
    });

    test('Manual enrollment requires valid email', async () => {
      const response = await request(app)
        .post('/api/v1/enrollment/manual/initiate')
        .set('X-Tenant-ID', testOrgId)
        .send({
          email: 'invalid-email'
        })
        .expect(400);

      expect(response.body.error).toBe('Validation failed');
      expect(response.body.details[0].msg).toContain('Valid email is required');
    });
  });

  describe('Enrollment Status and Management', () => {
    test('Get enrollment status', async () => {
      // Create test session
      const session = await EnrollmentSession.create({
        tenantId: testOrgId,
        sessionToken: enrollmentService.generateSessionToken(),
        enrollmentType: 'Manual',
        status: 'InProgress',
        deviceInfo: { email: 'status@test.com' },
        currentStep: 'device_info',
        expiresAt: new Date(Date.now() + 3600000)
      });

      const response = await request(app)
        .get(`/api/v1/enrollment/status/${session.sessionToken}`)
        .set('X-Tenant-ID', testOrgId)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.status).toBe('InProgress');
      expect(response.body.data.currentStep).toBe('device_info');
    });

    test('Cancel enrollment', async () => {
      // Create test session
      const session = await EnrollmentSession.create({
        tenantId: testOrgId,
        sessionToken: enrollmentService.generateSessionToken(),
        enrollmentType: 'Manual',
        status: 'InProgress',
        deviceInfo: { email: 'cancel@test.com' },
        expiresAt: new Date(Date.now() + 3600000)
      });

      const response = await request(app)
        .delete(`/api/v1/enrollment/${session.sessionToken}`)
        .set('X-Tenant-ID', testOrgId)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.status).toBe('Cancelled');

      // Verify session is cancelled
      const cancelledSession = await EnrollmentSession.findByToken(session.sessionToken);
      expect(cancelledSession.status).toBe('Cancelled');
    });

    test('List enrollment sessions', async () => {
      // Create multiple test sessions
      await EnrollmentSession.bulkCreate([
        {
          tenantId: testOrgId,
          sessionToken: enrollmentService.generateSessionToken(),
          enrollmentType: 'DEP',
          status: 'Completed',
          deviceInfo: { serialNumber: 'LIST001' },
          expiresAt: new Date(Date.now() + 3600000)
        },
        {
          tenantId: testOrgId,
          sessionToken: enrollmentService.generateSessionToken(),
          enrollmentType: 'Manual',
          status: 'InProgress',
          deviceInfo: { email: 'list@test.com' },
          expiresAt: new Date(Date.now() + 3600000)
        },
        {
          tenantId: testOrgId,
          sessionToken: enrollmentService.generateSessionToken(),
          enrollmentType: 'DEP',
          status: 'Failed',
          deviceInfo: { serialNumber: 'LIST002' },
          expiresAt: new Date(Date.now() + 3600000)
        }
      ]);

      // Test listing all sessions
      const allResponse = await request(app)
        .get('/api/v1/enrollment/sessions')
        .set('X-Tenant-ID', testOrgId)
        .expect(200);

      expect(allResponse.body.success).toBe(true);
      expect(allResponse.body.data.sessions).toHaveLength(3);
      expect(allResponse.body.data.pagination.total).toBe(3);

      // Test filtering by status
      const filteredResponse = await request(app)
        .get('/api/v1/enrollment/sessions?status=Completed')
        .set('X-Tenant-ID', testOrgId)
        .expect(200);

      expect(filteredResponse.body.data.sessions).toHaveLength(1);
      expect(filteredResponse.body.data.sessions[0].status).toBe('Completed');
    });
  });

  describe('Error Handling', () => {
    test('Handles duplicate device enrollment', async () => {
      // Create existing device
      await Device.create({
        udid: 'DUPLICATE-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        serialNumber: 'DUP123456',
        tenantId: testOrgId,
        enrollmentStatus: 'Enrolled',
        enrollmentMethod: 'DEP',
        platform: 'iOS'
      });

      // Try to enroll same device
      const initiateResponse = await request(app)
        .post('/api/v1/enrollment/dep/initiate')
        .set('X-Tenant-ID', testOrgId)
        .send({
          serialNumber: 'DUP123456',
          deviceName: 'Duplicate Device'
        })
        .expect(201);

      const sessionToken = initiateResponse.body.data.sessionToken;

      // Submit same UDID
      const deviceInfoResponse = await request(app)
        .post('/enroll/device-info')
        .send({
          sessionToken,
          udid: 'DUPLICATE-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          serialNumber: 'DUP123456',
          deviceName: 'Duplicate Device'
        })
        .expect(400);

      expect(deviceInfoResponse.body.error).toContain('already enrolled');
    });

    test('Handles rate limiting', async () => {
      const requests = [];
      
      // Make 11 requests (limit is 10)
      for (let i = 0; i < 11; i++) {
        requests.push(
          request(app)
            .post('/api/v1/enrollment/manual/initiate')
            .set('X-Tenant-ID', testOrgId)
            .send({ email: `test${i}@company.com` })
        );
      }

      const responses = await Promise.all(requests);
      const rateLimited = responses.find(r => r.status === 429);
      
      expect(rateLimited).toBeDefined();
      expect(rateLimited.body.error).toContain('Too many enrollment attempts');
    });
  });

  describe('Cleanup Operations', () => {
    test('Cleanup expired enrollment sessions', async () => {
      // Create expired and active sessions
      await EnrollmentSession.bulkCreate([
        {
          tenantId: testOrgId,
          sessionToken: 'expired-1',
          enrollmentType: 'DEP',
          status: 'Initiated',
          deviceInfo: {},
          expiresAt: new Date(Date.now() - 7200000) // 2 hours ago
        },
        {
          tenantId: testOrgId,
          sessionToken: 'expired-2',
          enrollmentType: 'Manual',
          status: 'InProgress',
          deviceInfo: {},
          expiresAt: new Date(Date.now() - 3600000) // 1 hour ago
        },
        {
          tenantId: testOrgId,
          sessionToken: 'active-1',
          enrollmentType: 'DEP',
          status: 'InProgress',
          deviceInfo: {},
          expiresAt: new Date(Date.now() + 3600000) // 1 hour from now
        }
      ]);

      const response = await request(app)
        .post('/api/v1/enrollment/cleanup')
        .set('X-Tenant-ID', testOrgId)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.cleanedUp).toBe(2);

      // Verify only active sessions remain
      const remainingSessions = await EnrollmentSession.findAll({
        where: { tenantId: testOrgId }
      });
      
      expect(remainingSessions).toHaveLength(1);
      expect(remainingSessions[0].sessionToken).toBe('active-1');
    });
  });
});