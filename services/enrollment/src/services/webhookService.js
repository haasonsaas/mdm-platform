const crypto = require('crypto');
const axios = require('axios');
const logger = require('../utils/logger');

class WebhookService {
  constructor() {
    this.timeout = parseInt(process.env.WEBHOOK_TIMEOUT_MS) || 10000;
    this.retryAttempts = parseInt(process.env.WEBHOOK_RETRY_ATTEMPTS) || 3;
    this.retryDelay = parseInt(process.env.WEBHOOK_RETRY_DELAY_MS) || 1000;
  }

  /**
   * Send enrollment notification webhook
   */
  async sendEnrollmentNotification(webhookUrl, payload, secret) {
    try {
      const webhookPayload = {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        type: 'enrollment',
        ...payload
      };

      await this.sendWebhook(webhookUrl, webhookPayload, secret);
      
      logger.info('Enrollment webhook sent successfully:', {
        webhookUrl: this.maskUrl(webhookUrl),
        eventType: payload.event,
        deviceUdid: payload.device?.udid,
        tenantId: payload.tenantId
      });

      return { success: true };
    } catch (error) {
      logger.error('Failed to send enrollment webhook:', {
        webhookUrl: this.maskUrl(webhookUrl),
        error: error.message,
        eventType: payload.event
      });
      throw error;
    }
  }

  /**
   * Send device status change webhook
   */
  async sendDeviceStatusWebhook(webhookUrl, deviceInfo, oldStatus, newStatus, secret) {
    try {
      const webhookPayload = {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        type: 'device_status_change',
        event: 'device_status_changed',
        device: {
          udid: deviceInfo.udid,
          serialNumber: deviceInfo.serialNumber,
          deviceName: deviceInfo.deviceName,
          model: deviceInfo.model,
          platform: deviceInfo.platform
        },
        statusChange: {
          from: oldStatus,
          to: newStatus,
          timestamp: new Date().toISOString()
        },
        tenantId: deviceInfo.tenantId
      };

      await this.sendWebhook(webhookUrl, webhookPayload, secret);
      
      logger.info('Device status webhook sent successfully:', {
        webhookUrl: this.maskUrl(webhookUrl),
        deviceUdid: deviceInfo.udid,
        statusChange: `${oldStatus} -> ${newStatus}`,
        tenantId: deviceInfo.tenantId
      });

      return { success: true };
    } catch (error) {
      logger.error('Failed to send device status webhook:', error);
      throw error;
    }
  }

  /**
   * Send generic webhook with retry logic
   */
  async sendWebhook(url, payload, secret, attempt = 1) {
    try {
      const headers = {
        'Content-Type': 'application/json',
        'User-Agent': 'MDM-Enrollment-Service/1.0',
        'X-MDM-Webhook-Timestamp': new Date().toISOString(),
        'X-MDM-Webhook-ID': payload.id || crypto.randomUUID()
      };

      // Add signature if secret is provided
      if (secret) {
        const signature = this.generateSignature(payload, secret);
        headers['X-MDM-Webhook-Signature'] = signature;
      }

      const response = await axios({
        method: 'POST',
        url,
        headers,
        data: payload,
        timeout: this.timeout,
        validateStatus: (status) => status >= 200 && status < 300
      });

      logger.debug('Webhook sent successfully:', {
        url: this.maskUrl(url),
        status: response.status,
        attempt,
        payloadType: payload.type
      });

      return response;
    } catch (error) {
      const isLastAttempt = attempt >= this.retryAttempts;
      
      logger.warn('Webhook delivery failed:', {
        url: this.maskUrl(url),
        attempt,
        error: error.message,
        status: error.response?.status,
        willRetry: !isLastAttempt
      });

      if (!isLastAttempt) {
        // Exponential backoff
        const delay = this.retryDelay * Math.pow(2, attempt - 1);
        await this.sleep(delay);
        return this.sendWebhook(url, payload, secret, attempt + 1);
      }

      throw new Error(`Webhook delivery failed after ${this.retryAttempts} attempts: ${error.message}`);
    }
  }

  /**
   * Generate HMAC signature for webhook
   */
  generateSignature(payload, secret) {
    const payloadString = JSON.stringify(payload);
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(payloadString);
    return `sha256=${hmac.digest('hex')}`;
  }

  /**
   * Verify webhook signature
   */
  verifySignature(payload, signature, secret) {
    try {
      const expectedSignature = this.generateSignature(payload, secret);
      
      // Use timing-safe comparison to prevent timing attacks
      return crypto.timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(expectedSignature)
      );
    } catch (error) {
      logger.error('Signature verification failed:', error);
      return false;
    }
  }

  /**
   * Send batch webhooks
   */
  async sendBatchWebhooks(webhooks) {
    const results = [];
    
    for (const webhook of webhooks) {
      try {
        const result = await this.sendWebhook(
          webhook.url,
          webhook.payload,
          webhook.secret
        );
        
        results.push({
          url: this.maskUrl(webhook.url),
          success: true,
          status: result.status
        });
      } catch (error) {
        results.push({
          url: this.maskUrl(webhook.url),
          success: false,
          error: error.message
        });
      }
    }

    return results;
  }

  /**
   * Test webhook endpoint
   */
  async testWebhook(url, secret) {
    try {
      const testPayload = {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        type: 'test',
        event: 'webhook_test',
        message: 'This is a test webhook from MDM Enrollment Service',
        data: {
          test: true,
          timestamp: new Date().toISOString()
        }
      };

      const response = await this.sendWebhook(url, testPayload, secret);
      
      return {
        success: true,
        status: response.status,
        message: 'Webhook test successful',
        responseTime: response.headers['x-response-time'] || 'unknown'
      };
    } catch (error) {
      return {
        success: false,
        error: error.message,
        message: 'Webhook test failed'
      };
    }
  }

  /**
   * Get webhook delivery status
   */
  async getWebhookStatus(webhookId) {
    // In a real implementation, you would track webhook deliveries
    // in a database and return the status
    
    return {
      id: webhookId,
      status: 'unknown',
      message: 'Webhook status tracking not implemented'
    };
  }

  /**
   * Mask URL for logging (hide sensitive information)
   */
  maskUrl(url) {
    try {
      const urlObj = new URL(url);
      
      // Mask password in URL
      if (urlObj.password) {
        urlObj.password = '***';
      }
      
      // Mask query parameters that might contain sensitive data
      const sensitiveParams = ['token', 'key', 'secret', 'password'];
      sensitiveParams.forEach(param => {
        if (urlObj.searchParams.has(param)) {
          urlObj.searchParams.set(param, '***');
        }
      });
      
      return urlObj.toString();
    } catch (error) {
      // If URL parsing fails, just return a generic masked version
      return url.replace(/\/\/[^@]*@/, '//***@');
    }
  }

  /**
   * Sleep utility for retry delays
   */
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Format enrollment webhook payload
   */
  formatEnrollmentPayload(event, device, session, additionalData = {}) {
    return {
      event,
      device: {
        udid: device.udid,
        serialNumber: device.serialNumber,
        deviceName: device.deviceName,
        model: device.model,
        modelName: device.modelName,
        productName: device.productName,
        osVersion: device.osVersion,
        deviceType: device.deviceType,
        platform: device.platform,
        enrollmentMethod: device.enrollmentMethod,
        enrollmentStatus: device.enrollmentStatus,
        enrollmentDate: device.enrollmentDate,
        isSupervised: device.isSupervised,
        lastCheckin: device.lastCheckin
      },
      session: {
        sessionToken: session.sessionToken,
        enrollmentType: session.enrollmentType,
        status: session.status,
        enrollingUser: session.enrollingUser,
        attemptCount: session.attemptCount,
        createdAt: session.createdAt,
        completedAt: session.completedAt
      },
      tenantId: device.tenantId,
      timestamp: new Date().toISOString(),
      ...additionalData
    };
  }

  /**
   * Validate webhook URL
   */
  validateWebhookUrl(url) {
    try {
      const urlObj = new URL(url);
      
      // Only allow HTTPS in production
      if (process.env.NODE_ENV === 'production' && urlObj.protocol !== 'https:') {
        return {
          valid: false,
          reason: 'HTTPS is required for webhook URLs in production'
        };
      }

      // Check for allowed protocols
      if (!['http:', 'https:'].includes(urlObj.protocol)) {
        return {
          valid: false,
          reason: 'Only HTTP and HTTPS protocols are allowed'
        };
      }

      // Check for localhost/private IPs in production
      if (process.env.NODE_ENV === 'production') {
        const hostname = urlObj.hostname;
        if (
          hostname === 'localhost' ||
          hostname === '127.0.0.1' ||
          hostname.startsWith('192.168.') ||
          hostname.startsWith('10.') ||
          hostname.startsWith('172.')
        ) {
          return {
            valid: false,
            reason: 'Private/localhost URLs are not allowed in production'
          };
        }
      }

      return { valid: true };
    } catch (error) {
      return {
        valid: false,
        reason: `Invalid URL format: ${error.message}`
      };
    }
  }

  /**
   * Webhook configuration helper
   */
  createWebhookConfig(url, secret, events = []) {
    const validation = this.validateWebhookUrl(url);
    if (!validation.valid) {
      throw new Error(validation.reason);
    }

    return {
      id: crypto.randomUUID(),
      url,
      secret,
      events: events.length > 0 ? events : [
        'enrollment_started',
        'enrollment_completed',
        'enrollment_failed',
        'device_status_changed'
      ],
      active: true,
      createdAt: new Date().toISOString()
    };
  }
}

module.exports = new WebhookService();