const { connect, JetStreamClient } = require('nats');
const { logger } = require('../utils/logger');

const STREAM_NAME = 'subscription-events';
const STREAM_NAME_ACKS = 'distribution-acks';
const STREAM_NAME_DLQ = 'dlq';
const STREAM_NAME_KEYWORDS = 'keyword-updates';

class NatsService {
  constructor() {
    this.nc = null;
    this.js = null;
    this.consumers = new Map();
  }

  async connect(config) {
    const servers = config.nats?.servers || ['nats://localhost:4222'];
    
    try {
      this.nc = await connect({
        servers,
        name: 'telegram-bot',
        maxReconnectAttempts: -1,
        reconnectTimeWait: 1000,
        user: config.nats?.user,
        pass: config.nats?.pass,
        token: config.nats?.token
      });

      this.js = new JetStreamClient(this.nc);
      
      logger.info({ servers }, 'NATS connected successfully');
      
      await this._setupStreams();
      
      this.nc.closed().then(() => {
        logger.warn('NATS connection closed');
      }).catch(err => {
        logger.error({ error: err.message }, 'NATS error');
      });

      return this.js;
    } catch (error) {
      logger.error({ error: error.message, servers }, 'Failed to connect to NATS');
      throw error;
    }
  }

  async _setupStreams() {
    const streamConfigs = [
      {
        name: STREAM_NAME,
        subjects: ['subscription.events'],
        retention: 'limits',
        maxBytes: 10 * 1024 * 1024 * 1024,
        maxAge: 7 * 24 * 60 * 60 * 1000000000,
        storage: 'file',
        replicas: 1
      },
      {
        name: STREAM_NAME_ACKS,
        subjects: ['distribution.acks'],
        retention: 'limits',
        maxAge: 3 * 24 * 60 * 60 * 1000000000,
        storage: 'file',
        replicas: 1
      },
      {
        name: STREAM_NAME_DLQ,
        subjects: ['dlq.*'],
        retention: 'limits',
        maxAge: 7 * 24 * 60 * 60 * 1000000000,
        storage: 'file',
        replicas: 1
      },
      {
        name: STREAM_NAME_KEYWORDS,
        subjects: ['keyword.updates'],
        retention: 'limits',
        maxAge: 1 * 24 * 60 * 60 * 1000000000,
        storage: 'file',
        replicas: 1
      }
    ];

    for (const streamConfig of streamConfigs) {
      try {
        const jsm = await this.js.jetstreamManager();
        await jsm.streams.add(streamConfig);
        logger.info({ stream: streamConfig.name }, 'Stream created or already exists');
      } catch (error) {
        if (error.message?.includes('already exists')) {
          logger.debug({ stream: streamConfig.name }, 'Stream already exists');
        } else {
          logger.error({ error: error.message, stream: streamConfig.name }, 'Failed to create stream');
        }
      }
    }
  }

  async publish(subject, data) {
    if (!this.js) {
      throw new Error('NATS not connected');
    }
    
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    
    try {
      const ack = await this.js.publish(subject, payload, {
        headers: {
          'trace-id': data.event_id || ''
        }
      });
      logger.debug({ subject, seq: ack.seq }, 'Message published');
      return ack;
    } catch (error) {
      logger.error({ error: error.message, subject }, 'Failed to publish message');
      throw error;
    }
  }

  async createConsumer(streamName, consumerName, config = {}) {
    const jsm = await this.js.jetstreamManager();
    
    const consumerConfig = {
      durable_name: consumerName,
      deliver_policy: 'all',
      ack_wait: 30 * 1000000000,
      max_deliver: 3,
      max_ack_pending: 100,
      replay_policy: 'instant',
      ...config
    };

    try {
      await jsm.consumers.add(streamName, consumerConfig);
      logger.info({ stream: streamName, consumer: consumerName }, 'Consumer created');
    } catch (error) {
      if (error.message?.includes('already exists')) {
        logger.debug({ stream: streamName, consumer: consumerName }, 'Consumer already exists');
      } else {
        logger.error({ error: error.message, stream: streamName, consumer: consumerName }, 'Failed to create consumer');
        throw error;
      }
    }

    const consumer = await this.js.consumers.get(streamName, consumerName);
    this.consumers.set(consumerName, consumer);
    
    return consumer;
  }

  async pullSubscribe(streamName, consumerName, callback, options = {}) {
    const { maxMessages = 10, timeout = 5000 } = options;
    
    let consumer;
    if (this.consumers.has(consumerName)) {
      consumer = this.consumers.get(consumerName);
    } else {
      consumer = await this.createConsumer(streamName, consumerName);
    }

    const iterator = await consumer.fetch({ max_messages: maxMessages, timeout });

    (async () => {
      for await (const msg of iterator) {
        try {
          const data = JSON.parse(msg.data.toString());
          await callback(data, msg);
          msg.ack();
        } catch (error) {
          logger.error({ error: error.message }, 'Error processing message');
          msg.nak();
        }
      }
    })();

    logger.info({ stream: streamName, consumer: consumerName }, 'Consumer started');
  }

  async publishAck(ackData) {
    return this.publish('distribution.acks', ackData);
  }

  async publishToDLQ(subject, data, error) {
    const dlqData = {
      ...data,
      dlq_reason: error.message,
      dlq_at: new Date().toISOString()
    };
    return this.publish(`dlq.${subject.split('.')[1]}`, dlqData);
  }

  async close() {
    if (this.nc) {
      await this.nc.close();
      logger.info('NATS connection closed');
    }
  }
}

const natsService = new NatsService();

module.exports = {
  natsService,
  STREAM_NAME,
  STREAM_NAME_ACKS,
  STREAM_NAME_DLQ,
  STREAM_NAME_KEYWORDS
};