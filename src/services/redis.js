const Redis = require('ioredis');
const { logger } = require('../utils/logger');

class RedisService {
  constructor() {
    this.client = null;
    this.subscriber = null;
  }

  async connect(config) {
    const redisConfig = {
      host: config.redis?.host || 'localhost',
      port: config.redis?.port || 6379,
      password: config.redis?.password,
      db: config.redis?.db || 0,
      retryStrategy: (times) => {
        const delay = Math.min(times * 50, 2000);
        return delay;
      },
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      lazyConnect: true
    };

    this.client = new Redis(redisConfig);
    this.subscriber = new Redis(redisConfig);

    this.client.on('connect', () => {
      logger.info('Redis client connected');
    });

    this.client.on('error', (err) => {
      logger.error({ error: err.message }, 'Redis client error');
    });

    this.client.on('ready', () => {
      logger.info('Redis client ready');
    });

    await this.client.connect();
    
    return this.client;
  }

  async get(key) {
    try {
      const value = await this.client.get(key);
      return value ? JSON.parse(value) : null;
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis GET error');
      return null;
    }
  }

  async set(key, value, ttl = 300) {
    try {
      const serialized = JSON.stringify(value);
      if (ttl > 0) {
        await this.client.setex(key, ttl, serialized);
      } else {
        await this.client.set(key, serialized);
      }
      return true;
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis SET error');
      return false;
    }
  }

  async del(key) {
    try {
      await this.client.del(key);
      return true;
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis DEL error');
      return false;
    }
  }

  async exists(key) {
    try {
      return await this.client.exists(key);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis EXISTS error');
      return 0;
    }
  }

  async expire(key, ttl) {
    try {
      return await this.client.expire(key, ttl);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis EXPIRE error');
      return 0;
    }
  }

  async hset(key, field, value) {
    try {
      return await this.client.hset(key, field, JSON.stringify(value));
    } catch (error) {
      logger.error({ error: error.message, key, field }, 'Redis HSET error');
      return 0;
    }
  }

  async hget(key, field) {
    try {
      const value = await this.client.hget(key, field);
      return value ? JSON.parse(value) : null;
    } catch (error) {
      logger.error({ error: error.message, key, field }, 'Redis HGET error');
      return null;
    }
  }

  async hgetall(key) {
    try {
      const data = await this.client.hgetall(key);
      const result = {};
      for (const [field, value] of Object.entries(data)) {
        try {
          result[field] = JSON.parse(value);
        } catch {
          result[field] = value;
        }
      }
      return result;
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis HGETALL error');
      return {};
    }
  }

  async hdel(key, ...fields) {
    try {
      return await this.client.hdel(key, ...fields);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis HDEL error');
      return 0;
    }
  }

  async incr(key) {
    try {
      return await this.client.incr(key);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis INCR error');
      return 0;
    }
  }

  async decr(key) {
    try {
      return await this.client.decr(key);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis DECR error');
      return 0;
    }
  }

  async zadd(key, score, member) {
    try {
      return await this.client.zadd(key, score, member);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis ZADD error');
      return 0;
    }
  }

  async zrange(key, start, stop) {
    try {
      return await this.client.zrange(key, start, stop);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis ZRANGE error');
      return [];
    }
  }

  async zrem(key, ...members) {
    try {
      return await this.client.zrem(key, ...members);
    } catch (error) {
      logger.error({ error: error.message, key }, 'Redis ZREM error');
      return 0;
    }
  }

  async publish(channel, message) {
    try {
      return await this.client.publish(channel, JSON.stringify(message));
    } catch (error) {
      logger.error({ error: error.message, channel }, 'Redis PUBLISH error');
      return 0;
    }
  }

  async subscribe(channel, callback) {
    await this.subscriber.subscribe(channel);
    this.subscriber.on('message', (ch, message) => {
      if (ch === channel) {
        try {
          callback(JSON.parse(message));
        } catch (error) {
          logger.error({ error: error.message, channel }, 'Failed to parse message');
        }
      }
    });
  }

  async ping() {
    try {
      return await this.client.ping();
    } catch (error) {
      logger.error({ error: error.message }, 'Redis PING error');
      return null;
    }
  }

  async close() {
    if (this.client) {
      await this.client.quit();
      logger.info('Redis client closed');
    }
    if (this.subscriber) {
      await this.subscriber.quit();
    }
  }

  async getKeys(pattern) {
    try {
      return await this.client.keys(pattern);
    } catch (error) {
      logger.error({ error: error.message, pattern }, 'Redis KEYS error');
      return [];
    }
  }
}

const redisService = new RedisService();

module.exports = { redisService };