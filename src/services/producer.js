const { v4: uuidv4 } = require('uuid');
const { natsService, STREAM_NAME } = require('./nats');
const { logger } = require('../utils/logger');

class MessageProducer {
  constructor() {
    this.sourceHandlers = new Map();
  }

  registerSourceHandler(source, handler) {
    this.sourceHandlers.set(source, handler);
    logger.info({ source }, 'Source handler registered');
  }

  async startPolling(interval = 30000) {
    logger.info({ interval }, 'Starting message polling');
    
    setInterval(async () => {
      await this.pollAllSources();
    }, interval);

    await this.pollAllSources();
  }

  async pollAllSources() {
    for (const [source, handler] of this.sourceHandlers.entries()) {
      try {
        const messages = await handler();
        for (const message of messages) {
          await this.publishMessage(message, source);
        }
      } catch (error) {
        logger.error({ error: error.message, source }, 'Error polling source');
      }
    }
  }

  async publishMessage(message, source = 'manual') {
    const eventData = {
      event_id: message.event_id || uuidv4(),
      subscription_id: message.subscription_id || message.id || uuidv4(),
      source,
      created_at: new Date().toISOString(),
      content: {
        title: message.title || message.content?.title || '',
        link: message.link || message.content?.link || '',
        description: message.description || message.content?.description || '',
        image: message.image || message.content?.image || ''
      },
      targets: message.targets || { telegram: [] },
      metadata: message.metadata || {}
    };

    try {
      await natsService.publish('subscription.events', eventData);
      logger.info({ 
        event_id: eventData.event_id, 
        source,
        targets: eventData.targets.telegram?.length || 0 
      }, 'Message published to JetStream');
      
      return eventData;
    } catch (error) {
      logger.error({ error: error.message, event_id: eventData.event_id }, 'Failed to publish message');
      throw error;
    }
  }

  async publishKeywordUpdate(keywords) {
    const updateData = {
      update_id: uuidv4(),
      keywords,
      updated_at: new Date().toISOString()
    };

    try {
      await natsService.publish('keyword.updates', updateData);
      logger.info({ count: keywords.length }, 'Keyword update published');
      return updateData;
    } catch (error) {
      logger.error({ error: error.message }, 'Failed to publish keyword update');
      throw error;
    }
  }
}

const messageProducer = new MessageProducer();

async function createPostgresSourceHandler(config) {
  const { Pool } = require('pg');
  
  const pool = new Pool({
    host: config.database?.host || 'localhost',
    port: config.database?.port || 5432,
    database: config.database?.name || 'telegram_bot',
    user: config.database?.user || 'postgres',
    password: config.database?.password
  });

  let lastProcessedId = 0;

  return async () => {
    try {
      const result = await pool.query(
        `SELECT * FROM subscriptions 
         WHERE id > $1 AND status = 'active' 
         ORDER BY id ASC 
         LIMIT 100`,
        [lastProcessedId]
      );

      if (result.rows.length > 0) {
        lastProcessedId = result.rows[result.rows.length - 1].id;
      }

      return result.rows.map(row => ({
        subscription_id: `sub-${row.id}`,
        title: row.title,
        description: row.description,
        link: row.link,
        targets: { telegram: row.target_chat_ids || [] }
      }));
    } catch (error) {
      logger.error({ error: error.message }, 'PostgreSQL query error');
      return [];
    }
  };
}

async function createApiSourceHandler(config) {
  const axios = require('axios');
  
  const apiUrl = config.api?.webhookUrl || config.api?.pollUrl;
  const apiKey = config.api?.apiKey;
  
  if (!apiUrl) {
    return async () => [];
  }

  let lastFetchTime = new Date(0);

  return async () => {
    try {
      const response = await axios.get(apiUrl, {
        headers: apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {},
        params: { since: lastFetchTime.toISOString() }
      });

      lastFetchTime = new Date();

      const messages = (response.data?.items || response.data || []).map(item => ({
        subscription_id: item.id || uuidv4(),
        title: item.title || item.name,
        description: item.description,
        link: item.url || item.link,
        targets: { telegram: item.chat_ids || [] },
        metadata: item
      }));

      return messages;
    } catch (error) {
      logger.error({ error: error.message }, 'API fetch error');
      return [];
    }
  };
}

module.exports = {
  messageProducer,
  createPostgresSourceHandler,
  createApiSourceHandler
};