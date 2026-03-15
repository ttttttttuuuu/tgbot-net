const { natsService, STREAM_NAME, STREAM_NAME_ACKS } = require('./nats');
const { telegramService } = require('./telegram');
const { redisService } = require('./redis');
const { checkRateLimit, resetRateLimitIfNeeded } = require('../middleware/ratelimit');
const { logger } = require('../utils/logger');
const { createRetryHandler } = require('../utils/retry');

const CONSUMER_NAME = 'distribution-worker';

class MessageConsumer {
  constructor() {
    this.isProcessing = false;
    this.messageQueue = [];
    this.config = null;
  }

  async start(config) {
    this.config = config;
    logger.info('Starting message consumer');

    await natsService.pullSubscribe(
      STREAM_NAME,
      CONSUMER_NAME,
      async (data, msg) => {
        await this.handleMessage(data, msg);
      },
      { maxMessages: 10, timeout: 5000 }
    );
  }

  async handleMessage(data, msg) {
    const { event_id, content, targets } = data;
    const traceId = event_id;
    
    logger.info({ 
      trace_id: traceId, 
      event_id, 
      targets: targets?.telegram?.length || 0 
    }, 'Processing message');

    const results = [];
    const chatIds = targets?.telegram || [];

    for (const chatId of chatIds) {
      try {
        const canSend = await checkRateLimit(redisService, chatId, this.config);
        
        if (!canSend) {
          results.push({
            chat_id: chatId.toString(),
            success: false,
            error: 'Rate limit exceeded'
          });
          logger.warn({ chat_id: chatId, event_id }, 'Rate limit exceeded');
          continue;
        }

        const sendResult = await this.sendToTelegram(chatId, content);
        
        results.push({
          chat_id: chatId.toString(),
          success: sendResult,
          message_id: sendResult?.message_id
        });

        await resetRateLimitIfNeeded(redisService, chatId);
        
      } catch (error) {
        logger.error({ 
          error: error.message, 
          chat_id: chatId, 
          event_id 
        }, 'Failed to send message to chat');
        
        results.push({
          chat_id: chatId.toString(),
          success: false,
          error: error.message
        });
      }
    }

    await this.publishAck(event_id, results);

    try {
      msg.ack();
    } catch (error) {
      logger.error({ error: error.message }, 'Failed to ack message');
    }
  }

  async sendToTelegram(chatId, content) {
    const retryHandler = createRetryHandler({
      maxRetries: 3,
      baseDelay: 1000,
      maxDelay: 15000
    });

    return retryHandler(async () => {
      const messageText = this.formatMessage(content);
      
      if (content.image) {
        await telegramService.sendPhoto(chatId, content.image, messageText);
      } else {
        await telegramService.sendMessage(chatId, messageText);
      }
      
      return true;
    });
  }

  formatMessage(content) {
    const parts = [];
    
    if (content.title) {
      parts.push(`<b>${this.escapeHtml(content.title)}</b>`);
    }
    
    if (content.description) {
      parts.push(`\n${this.escapeHtml(content.description)}`);
    }
    
    if (content.link) {
      parts.push(`\n<a href="${this.escapeHtml(content.link)}">查看详情</a>`);
      parts.push(`\n🔗 ${this.escapeHtml(content.link)}`);
      parts.push(`\n<a href="${this.escapeHtml(content.link)}">🔗 链接</a>`);
      parts.push(`\n<a href="${this.escapeHtml(content.link)}">📎 查看</a>`);
    }
    
    return parts.join('\n');
  }

  escapeHtml(text) {
    if (!text) return '';
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  async publishAck(eventId, results) {
    const successCount = results.filter(r => r.success).length;
    const totalCount = results.length;
    
    let status = 'success';
    if (successCount === 0) {
      status = 'failed';
    } else if (successCount < totalCount) {
      status = 'partial';
    }

    const ackData = {
      event_id: eventId,
      status,
      details: results,
      completed_at: new Date().toISOString()
    };

    try {
      await natsService.publishAck(ackData);
      logger.info({ 
        event_id: eventId, 
        status, 
        success: successCount, 
        total: totalCount 
      }, 'Status feedback published');
    } catch (error) {
      logger.error({ error: error.message, event_id: eventId }, 'Failed to publish ack');
    }

    if (this.config?.callback?.url) {
      await this.sendCallback(this.config.callback.url, ackData);
    }
  }

  async sendCallback(url, data) {
    const axios = require('axios');
    
    try {
      await axios.post(url, data, {
        timeout: 5000,
        headers: { 'Content-Type': 'application/json' }
      });
      logger.debug({ url }, 'Callback sent successfully');
    } catch (error) {
      logger.warn({ error: error.message, url }, 'Failed to send callback');
    }
  }
}

const messageConsumer = new MessageConsumer();

module.exports = { messageConsumer };