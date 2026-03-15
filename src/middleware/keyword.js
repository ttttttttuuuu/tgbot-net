const { redisService } = require('../services/redis');
const { logger } = require('../utils/logger');

const KEYWORDS_KEY = 'keywords:list';
const KEYWORDS_HASH_KEY = 'keywords:hash';
const KEYWORDS_TTL = 300;

let refreshInterval = null;
let lastRefreshTime = null;

async function loadKeywordsFromBackend(config) {
  const axios = require('axios');
  
  const keywordsUrl = config.keywords?.sourceUrl || config.api?.keywordsUrl;
  
  if (!keywordsUrl) {
    logger.warn('No keywords source URL configured');
    return [];
  }

  try {
    const response = await axios.get(keywordsUrl, {
      timeout: 10000,
      headers: config.api?.apiKey ? { 'Authorization': `Bearer ${config.api.apiKey}` } : {}
    });

    const keywords = response.data?.keywords || response.data || [];
    
    logger.info({ count: keywords.length }, 'Keywords loaded from backend');
    return keywords;
  } catch (error) {
    logger.error({ error: error.message }, 'Failed to load keywords from backend');
    return [];
  }
}

async function refreshKeywords(config) {
  logger.info('Refreshing keywords...');
  
  try {
    const keywords = await loadKeywordsFromBackend(config);
    
    if (keywords.length === 0) {
      logger.warn('No keywords received from backend');
      return;
    }

    await redisService.del(KEYWORDS_HASH_KEY);
    
    for (const keyword of keywords) {
      const key = keyword.trigger?.toLowerCase() || keyword.keyword?.toLowerCase();
      if (key) {
        await redisService.hset(KEYWORDS_HASH_KEY, key, keyword);
      }
    }

    await redisService.set(KEYWORDS_KEY, keywords, config.keywords?.refresh_ttl || KEYWORDS_TTL);
    
    lastRefreshTime = new Date();
    
    logger.info({ count: keywords.length, last_refresh: lastRefreshTime }, 'Keywords refreshed');
  } catch (error) {
    logger.error({ error: error.message }, 'Failed to refresh keywords');
  }
}

function startKeywordRefresh(config) {
  const interval = config.keywords?.refresh_interval || 300000;
  
  refreshInterval = setInterval(() => {
    refreshKeywords(config);
  }, interval);

  refreshKeywords(config);
  
  logger.info({ interval }, 'Keyword auto-refresh started');
}

function stopKeywordRefresh() {
  if (refreshInterval) {
    clearInterval(refreshInterval);
    refreshInterval = null;
    logger.info('Keyword auto-refresh stopped');
  }
}

async function getAllKeywords() {
  try {
    const keywords = await redisService.get(KEYWORDS_KEY);
    return keywords || [];
  } catch (error) {
    logger.error({ error: error.message }, 'Failed to get all keywords');
    return [];
  }
}

async function getKeywordResponse(trigger) {
  const key = trigger.toLowerCase();
  
  try {
    const keyword = await redisService.hget(KEYWORDS_HASH_KEY, key);
    return keyword || null;
  } catch (error) {
    logger.error({ error: error.message, trigger }, 'Failed to get keyword response');
    return null;
  }
}

async function matchKeyword(text) {
  if (!text) return null;
  
  const textLower = text.toLowerCase();
  const keywords = await getAllKeywords();
  
  for (const keyword of keywords) {
    const trigger = keyword.trigger?.toLowerCase() || keyword.keyword?.toLowerCase();
    if (trigger && textLower.includes(trigger)) {
      logger.debug({ matched: trigger, text: textLower }, 'Keyword matched');
      return keyword;
    }
  }
  
  return null;
}

async function addKeyword(keyword) {
  const key = keyword.trigger?.toLowerCase() || keyword.keyword?.toLowerCase();
  if (!key) {
    throw new Error('Keyword trigger is required');
  }

  await redisService.hset(KEYWORDS_HASH_KEY, key, keyword);
  
  const keywords = await getAllKeywords();
  await redisService.set(KEYWORDS_KEY, [...keywords, keyword], KEYWORDS_TTL);
  
  logger.info({ key }, 'Keyword added');
}

async function removeKeyword(trigger) {
  const key = trigger.toLowerCase();
  
  await redisService.hdel(KEYWORDS_HASH_KEY, key);
  
  const keywords = await getAllKeywords();
  const filtered = keywords.filter(k => 
    (k.trigger?.toLowerCase() || k.keyword?.toLowerCase()) !== key
  );
  await redisService.set(KEYWORDS_KEY, filtered, KEYWORDS_TTL);
  
  logger.info({ key }, 'Keyword removed');
}

async function clearKeywords() {
  await redisService.del(KEYWORDS_KEY);
  await redisService.del(KEYWORDS_HASH_KEY);
  logger.info('All keywords cleared');
}

async function getKeywordsStats() {
  const keywords = await getAllKeywords();
  return {
    total: keywords.length,
    last_refresh: lastRefreshTime,
    cached: await redisService.exists(KEYWORDS_HASH_KEY) > 0
  };
}

module.exports = {
  refreshKeywords,
  startKeywordRefresh,
  stopKeywordRefresh,
  getAllKeywords,
  getKeywordResponse,
  matchKeyword,
  addKeyword,
  removeKeyword,
  clearKeywords,
  getKeywordsStats
};