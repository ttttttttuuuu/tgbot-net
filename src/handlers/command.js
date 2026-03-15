const { telegramService } = require('../services/telegram');
const { redisService } = require('../services/redis');
const { getRateLimitStatus } = require('../middleware/ratelimit');
const { getKeywordsStats } = require('../middleware/keyword');
const { logger } = require('../utils/logger');

const SESSION_PREFIX = 'session:';

function setupCommandHandlers(bot, config) {
  bot.command('start', async (ctx) => {
    const userId = ctx.from.id;
    const firstName = ctx.from.first_name || '';
    
    logger.info({ user_id: userId, command: 'start' }, 'User started bot');
    
    const welcomeMessage = `
👋 欢迎, ${firstName}!

我是您的 Telegram 消息订阅机器人。

📚 可用命令:
/start - 开始使用
/help - 帮助信息
/status - 查看状态
/keywords - 关键字列表
/limits - 查看限制

🔍 自动回复:
发送包含关键字的消息，我会自动回复相关内容。
    `.trim();

    await ctx.reply(welcomeMessage);
    
    await saveUserSession(userId, { 
      started_at: new Date().toISOString(),
      username: ctx.from.username
    });
  });

  bot.command('help', async (ctx) => {
    const helpMessage = `
📖 帮助文档

<b>基本命令:</b>
/start - 启动机器人
/help - 显示帮助
/status - 查看当前状态
/keywords - 查看关键字列表
/limits - 查看发送限制

<b>功能说明:</b>
• 自动回复 - 发送消息中的关键字会自动回复
• 限流保护 - 每分钟限制发送次数
• 群组支持 - 支持私聊和群组

<b>如有疑问，请联系管理员。</b>
    `.trim();

    await ctx.reply(helpMessage, { parse_mode: 'HTML' });
  });

  bot.command('status', async (ctx) => {
    const userId = ctx.from.id;
    
    const [rateLimitStatus, keywordsStats, session] = await Promise.all([
      getRateLimitStatus(redisService, userId, config),
      getKeywordsStats(),
      getUserSession(userId)
    ]);

    const statusMessage = `
📊 状态信息

<b>限流状态:</b>
• 剩余次数: ${rateLimitStatus.remaining}/${rateLimitStatus.limit}
• 重置时间: ${rateLimitStatus.reset_in}秒

<b>关键字:</b>
• 总数: ${keywordsStats.total}
• 最后更新: ${keywordsStats.last_refresh || 'N/A'}

<b>会话:</b>
• 开始时间: ${session?.started_at || 'N/A'}
    `.trim();

    await ctx.reply(statusMessage, { parse_mode: 'HTML' });
  });

  bot.command('keywords', async (ctx) => {
    const { getAllKeywords } = require('../middleware/keyword');
    const keywords = await getAllKeywords();
    
    if (keywords.length === 0) {
      await ctx.reply('暂无关键字配置。');
      return;
    }

    const keywordList = keywords
      .slice(0, 20)
      .map(k => `• ${k.trigger || k.keyword}: ${k.response || k.reply?.substring(0, 50)}`)
      .join('\n');

    const message = `
📝 关键字列表 (${keywords.length})

${keywordList}

${keywords.length > 20 ? `\n...还有 ${keywords.length - 20} 个关键字` : ''}
    `.trim();

    await ctx.reply(message);
  });

  bot.command('limits', async (ctx) => {
    const userId = ctx.from.id;
    const status = await getRateLimitStatus(redisService, userId, config);
    
    const progress = '█'.repeat(Math.floor(status.remaining / status.limit * 10)) + 
                     '░'.repeat(10 - Math.floor(status.remaining / status.limit * 10));
    
    const message = `
⚡ 发送限制

<code>${progress}</code>

剩余: ${status.remaining}/${status.limit}
重置: ${status.reset_in}秒
    `.trim();

    await ctx.reply(message, { parse_mode: 'HTML' });
  });

  bot.command('refresh', async (ctx) => {
    const userId = ctx.from.id;
    
    if (!isAdmin(userId, config)) {
      await ctx.reply('❌ 只有管理员可以执行此操作。');
      return;
    }

    const { refreshKeywords } = require('../middleware/keyword');
    await refreshKeywords(config);
    
    await ctx.reply('✅ 关键字已刷新。');
  });

  logger.info('Command handlers registered');
}

async function saveUserSession(userId, sessionData) {
  const key = `${SESSION_PREFIX}${userId}`;
  const existing = await redisService.get(key) || {};
  await redisService.set(key, { ...existing, ...sessionData }, 3600);
}

async function getUserSession(userId) {
  const key = `${SESSION_PREFIX}${userId}`;
  return await redisService.get(key);
}

async function clearUserSession(userId) {
  const key = `${SESSION_PREFIX}${userId}`;
  return await redisService.del(key);
}

function isAdmin(userId, config) {
  const adminIds = config.bot?.admin_ids || [];
  return adminIds.includes(userId);
}

module.exports = {
  setupCommandHandlers,
  saveUserSession,
  getUserSession,
  clearUserSession,
  isAdmin
};