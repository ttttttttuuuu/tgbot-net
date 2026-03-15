const { logger } = require('../utils/logger');

const RATELIMIT_PREFIX = 'ratelimit:';
const DEFAULT_LIMIT = 10;
const DEFAULT_WINDOW = 60;

const luaScript = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local current = tonumber(ARGV[3])

local existing = redis.call('GET', key)
if existing then
  local remaining = tonumber(existing) - current
  if remaining < 0 then
    return 0
  end
  return remaining
else
  return limit
end
`;

const luaScriptIncr = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])

local current = redis.call('GET', key)
if current then
  local new_val = tonumber(current) + 1
  if new_val > limit then
    return -1
  end
  redis.call('SET', key, new_val, 'EX', window)
  return new_val
else
  redis.call('SET', key, 1, 'EX', window)
  return 1
end
`;

async function checkRateLimit(redis, userId, config) {
  const limit = config.ratelimit?.default_limit || DEFAULT_LIMIT;
  const window = config.ratelimit?.window_seconds || DEFAULT_WINDOW;
  
  const key = `${RATELIMIT_PREFIX}${userId}`;

  try {
    const result = await redis.client.eval(luaScriptIncr, 1, key, limit, window);
    
    if (result === -1) {
      logger.warn({ user_id: userId, limit, window }, 'Rate limit exceeded');
      return false;
    }
    
    return true;
  } catch (error) {
    logger.error({ error: error.message, user_id: userId }, 'Rate limit check error');
    return true;
  }
}

async function getRateLimitStatus(redis, userId, config) {
  const limit = config.ratelimit?.default_limit || DEFAULT_LIMIT;
  const window = config.ratelimit?.window_seconds || DEFAULT_WINDOW;
  
  const key = `${RATELIMIT_PREFIX}${userId}`;

  try {
    const current = await redis.get(key);
    const remaining = current ? Math.max(0, limit - current) : limit;
    
    const ttl = await redis.client.ttl(key);
    
    return {
      limit,
      remaining,
      reset_in: ttl > 0 ? ttl : window
    };
  } catch (error) {
    logger.error({ error: error.message, user_id: userId }, 'Failed to get rate limit status');
    return {
      limit,
      remaining: limit,
      reset_in: window
    };
  }
}

async function resetRateLimit(redis, userId) {
  const key = `${RATELIMIT_PREFIX}${userId}`;
  try {
    await redis.del(key);
    return true;
  } catch (error) {
    logger.error({ error: error.message, user_id: userId }, 'Failed to reset rate limit');
    return false;
  }
}

async function resetRateLimitIfNeeded(redis, userId) {
  return resetRateLimit(redis, userId);
}

async function setRateLimit(redis, userId, count, ttl) {
  const key = `${RATELIMIT_PREFIX}${userId}`;
  try {
    await redis.set(key, count, ttl);
    return true;
  } catch (error) {
    logger.error({ error: error.message, user_id: userId }, 'Failed to set rate limit');
    return false;
  }
}

async function getRemainingRequests(redis, userId, config) {
  const status = await getRateLimitStatus(redis, userId, config);
  return status.remaining;
}

function createRatelimitMiddleware(config) {
  return async (ctx, next) => {
    const userId = ctx.from?.id || ctx.chat?.id;
    
    if (!userId) {
      return next();
    }

    const isAllowed = await checkRateLimit(redisService, userId, config);
    
    if (!isAllowed) {
      await ctx.reply('⚠️ 您已达到消息发送限制，请稍后再试。');
      return;
    }

    await next();
  };
}

module.exports = {
  checkRateLimit,
  getRateLimitStatus,
  resetRateLimit,
  resetRateLimitIfNeeded,
  setRateLimit,
  getRemainingRequests,
  createRatelimitMiddleware,
  RATELIMIT_PREFIX
};