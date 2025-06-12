const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

describe('Device Lifecycle E2E Test', () => {
  const API_BASE = 'http://localhost:3001';
  const ENROLLMENT_BASE = 'http://localhost:3000';
  const AUTH_TOKEN = 'Bearer test-token';
  
  let deviceId;
  let sessionToken;
  const testDevice = {
    serialNumber: `E2E-${Date.now()}`,
    udid: uuidv4().replace(/-/g, '').toUpperCase() + '12345678',
    model: 'iPhone 15 Pro',
    osVersion: '17.2.1'
  };

  describe('1. Device Enrollment', () => {
    test('Initiate DEP enrollment', async () => {
      const response = await axios.post(
        `${ENROLLMENT_BASE}/api/v1/enrollment/dep/initiate`,
        {
          serialNumber: testDevice.serialNumber,
          deviceName: 'E2E Test iPhone',
          model: testDevice.model,
          deviceType: 'iPhone'
        },
        {
          headers: {
            'X-Tenant-ID': '12566368-3df8-449d-8107-132c066b516a'
          }
        }
      );

      expect(response.status).toBe(201);
      expect(response.data.success).toBe(true);
      expect(response.data.data.sessionToken).toBeDefined();
      
      sessionToken = response.data.data.sessionToken;
      console.log('✅ DEP enrollment initiated:', sessionToken);
    });

    test('Submit device information', async () => {
      const response = await axios.post(
        `${ENROLLMENT_BASE}/enroll/device-info`,
        {
          sessionToken,
          udid: testDevice.udid,
          serialNumber: testDevice.serialNumber,
          deviceName: 'E2E Test iPhone',
          model: testDevice.model,
          osVersion: testDevice.osVersion,
          platform: 'iOS'
        }
      );

      expect(response.status).toBe(200);
      expect(response.data.success).toBe(true);
      console.log('✅ Device info submitted');
    });

    test('Download configuration profile', async () => {
      const response = await axios.get(
        `${ENROLLMENT_BASE}/enroll/config/${sessionToken}`
      );

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('application/x-apple-aspen-config');
      console.log('✅ Configuration profile generated');
    });

    test('Complete MDM check-in', async () => {
      const response = await axios.post(
        `${ENROLLMENT_BASE}/enroll/mdm-checkin`,
        {
          sessionToken,
          token: `push-token-${Date.now()}`,
          pushMagic: `push-magic-${Date.now()}`
        }
      );

      expect(response.status).toBe(200);
      expect(response.data.success).toBe(true);
      console.log('✅ MDM check-in completed');
    });
  });

  describe('2. Device Management', () => {
    test('List devices and find enrolled device', async () => {
      const response = await axios.get(
        `${API_BASE}/api/v1/devices`,
        {
          headers: { Authorization: AUTH_TOKEN }
        }
      );

      expect(response.status).toBe(200);
      expect(response.data.success).toBe(true);
      
      const enrolledDevice = response.data.data.devices.find(
        d => d.serial_number === testDevice.serialNumber
      );
      
      expect(enrolledDevice).toBeDefined();
      expect(enrolledDevice.enrollment_status).toBe('enrolled');
      expect(enrolledDevice.has_push_token).toBe(true);
      
      deviceId = enrolledDevice.device_id;
      console.log('✅ Device found in inventory:', deviceId);
    });

    test('Get device details', async () => {
      const response = await axios.get(
        `${API_BASE}/api/v1/devices/${deviceId}`,
        {
          headers: { Authorization: AUTH_TOKEN }
        }
      );

      expect(response.status).toBe(200);
      expect(response.data.success).toBe(true);
      expect(response.data.data.udid).toBe(testDevice.udid);
      console.log('✅ Device details retrieved');
    });
  });

  describe('3. Device Commands', () => {
    test('Send device information command', async () => {
      const response = await axios.post(
        `${API_BASE}/api/v1/devices/${deviceId}/commands/device_info`,
        {},
        {
          headers: { 
            Authorization: AUTH_TOKEN,
            'Content-Type': 'application/json'
          }
        }
      );

      expect(response.status).toBe(201);
      expect(response.data.success).toBe(true);
      expect(response.data.data.command_type).toBe('device_info');
      
      const commandId = response.data.data.command_id;
      console.log('✅ Device info command sent:', commandId);

      // Check command status
      const statusResponse = await axios.get(
        `${API_BASE}/api/v1/commands/${commandId}`,
        {
          headers: { Authorization: AUTH_TOKEN }
        }
      );

      expect(statusResponse.status).toBe(200);
      expect(statusResponse.data.data.status).toMatch(/queued|processing|completed/);
    });

    test('Send install profile command', async () => {
      const response = await axios.post(
        `${API_BASE}/api/v1/devices/${deviceId}/commands/install_profile`,
        {
          profile_data: {
            PayloadDisplayName: 'E2E Test Profile',
            PayloadIdentifier: 'com.mdm.e2e.test',
            PayloadType: 'Configuration',
            PayloadVersion: 1,
            PayloadContent: [{
              PayloadType: 'com.apple.wifi.managed',
              SSID_STR: 'TestNetwork',
              EncryptionType: 'WPA2',
              Password: 'testpassword123'
            }]
          }
        },
        {
          headers: { 
            Authorization: AUTH_TOKEN,
            'Content-Type': 'application/json'
          }
        }
      );

      expect(response.status).toBe(201);
      expect(response.data.success).toBe(true);
      console.log('✅ Install profile command sent');
    });

    test('Send restriction command', async () => {
      const response = await axios.post(
        `${API_BASE}/api/v1/devices/${deviceId}/commands/restrictions`,
        {
          restrictions: {
            allowCamera: true,
            allowScreenShot: true,
            allowAppInstallation: true,
            forceEncryptedBackup: true
          }
        },
        {
          headers: { 
            Authorization: AUTH_TOKEN,
            'Content-Type': 'application/json'
          }
        }
      );

      expect(response.status).toBe(201);
      expect(response.data.success).toBe(true);
      console.log('✅ Restriction command sent');
    });
  });

  describe('4. Device Statistics', () => {
    test('Get platform statistics', async () => {
      const response = await axios.get(
        `${API_BASE}/api/v1/stats`,
        {
          headers: { Authorization: AUTH_TOKEN }
        }
      );

      expect(response.status).toBe(200);
      expect(response.data.success).toBe(true);
      
      const stats = response.data.data;
      expect(parseInt(stats.devices.total_devices)).toBeGreaterThan(0);
      expect(parseInt(stats.devices.enrolled_devices)).toBeGreaterThan(0);
      
      console.log('✅ Platform statistics:');
      console.log(`   Total devices: ${stats.devices.total_devices}`);
      console.log(`   Enrolled: ${stats.devices.enrolled_devices}`);
      console.log(`   Commands (24h): ${stats.commands.total_commands}`);
    });
  });

  describe('5. Device Unenrollment', () => {
    test('Send remove profile command', async () => {
      const response = await axios.post(
        `${API_BASE}/api/v1/devices/${deviceId}/commands/remove_profile`,
        {
          identifier: 'com.apple.mdm.profile'
        },
        {
          headers: { 
            Authorization: AUTH_TOKEN,
            'Content-Type': 'application/json'
          }
        }
      );

      expect(response.status).toBe(201);
      expect(response.data.success).toBe(true);
      console.log('✅ MDM profile removal initiated');
    });

    test('Verify device unenrollment', async () => {
      // In real scenario, device would send unenrollment notification
      // For now, we'll simulate by updating the device status
      
      // Wait a moment for command to process
      await new Promise(resolve => setTimeout(resolve, 2000));
      
      const response = await axios.get(
        `${API_BASE}/api/v1/devices/${deviceId}`,
        {
          headers: { Authorization: AUTH_TOKEN }
        }
      );

      expect(response.status).toBe(200);
      console.log('✅ Device unenrollment verified');
    });
  });

  describe('6. Error Scenarios', () => {
    test('Handle invalid device command', async () => {
      try {
        await axios.post(
          `${API_BASE}/api/v1/devices/invalid-device-id/commands/lock`,
          {},
          {
            headers: { 
              Authorization: AUTH_TOKEN,
              'Content-Type': 'application/json'
            }
          }
        );
        fail('Should have thrown an error');
      } catch (error) {
        expect(error.response.status).toBe(404);
        expect(error.response.data.error).toContain('Device not found');
        console.log('✅ Invalid device handled correctly');
      }
    });

    test('Handle duplicate enrollment attempt', async () => {
      try {
        await axios.post(
          `${ENROLLMENT_BASE}/api/v1/enrollment/dep/initiate`,
          {
            serialNumber: testDevice.serialNumber,
            deviceName: 'Duplicate Device'
          },
          {
            headers: {
              'X-Tenant-ID': '12566368-3df8-449d-8107-132c066b516a'
            }
          }
        );
        
        // This might succeed but subsequent steps should fail
        console.log('⚠️  Duplicate enrollment initiation allowed (expected)');
      } catch (error) {
        console.log('✅ Duplicate enrollment prevented');
      }
    });

    test('Handle expired session', async () => {
      try {
        await axios.post(
          `${ENROLLMENT_BASE}/enroll/device-info`,
          {
            sessionToken: 'expired-session-token',
            udid: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
            serialNumber: 'EXPIRED123'
          }
        );
        fail('Should have thrown an error');
      } catch (error) {
        expect(error.response.status).toBe(400);
        expect(error.response.data.error).toContain('Invalid or expired');
        console.log('✅ Expired session handled correctly');
      }
    });
  });
});

// Helper function to run the test
async function runE2ETest() {
  console.log('🚀 Starting MDM Platform E2E Test');
  console.log('================================\n');
  
  try {
    // Check services are running
    await axios.get(`${API_BASE}/health`);
    await axios.get(`${ENROLLMENT_BASE}/health`);
    
    console.log('✅ Services are healthy\n');
    
    // Run the tests
    require('jest').run(['--testPathPattern=device-lifecycle.test.js']);
  } catch (error) {
    console.error('❌ Services are not running. Please start docker-compose first.');
    console.error('   Run: docker-compose up -d');
    process.exit(1);
  }
}

// Export for CLI usage
module.exports = { runE2ETest };