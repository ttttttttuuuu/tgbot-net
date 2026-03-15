const { telegramService } = require('../services/telegram');
const { matchKeyword } = require('../middleware/keyword');
const { logger } = require('../utils/logger');

function setupKeyboardHandlers(bot, config) {
  bot.on('message', async (ctx, next) => {
    if (!ctx.message || !ctx.message.text) {
      return next();
    }

    const messageText = ctx.message.text;
    const chatId = ctx.chat.id;
    const userId = ctx.from?.id;

    if (messageText.startsWith('/')) {
      return next();
    }

    const keyword = await matchKeyword(messageText);

    if (keyword) {
      logger.info({ 
        chat_id: chatId, 
        user_id: userId, 
        trigger: keyword.trigger || keyword.keyword 
      }, 'Keyword matched');

      await sendKeywordResponse(ctx, keyword);
      return;
    }

    return next();
  });

  bot.on('callback_query', async (ctx) => {
    const callbackData = ctx.callbackQuery.data;
    const chatId = ctx.callbackQuery.message?.chat?.id;
    const userId = ctx.callbackQuery.from?.id;

    logger.info({ callback_data: callbackData, chat_id: chatId }, 'Callback query received');

    if (callbackData.startsWith('action:')) {
      const [, action, value] = callbackData.split(':');
      
      switch (action) {
        case 'subscribe':
          await handleSubscribeAction(ctx, value);
          break;
        case 'unsubscribe':
          await handleUnsubscribeAction(ctx, value);
          break;
        case 'settings':
          await handleSettingsAction(ctx, value);
          break;
        default:
          logger.warn({ action }, 'Unknown callback action');
      }
    }

    await ctx.answerCbQuery();
  });

  bot.on('chat_join_request', async (ctx) => {
    const chatId = ctx.chatJoinRequest.chat.id;
    const userId = ctx.chatJoinRequest.user.id;
    const inviteLink = ctx.chatJoinRequest.invite_link?.invite_link;

    logger.info({ chat_id: chatId, user_id: userId }, 'Chat join request received');

    const autoApprove = config.autoJoin?.enabled !== false;

    if (autoApprove) {
      try {
        await telegramService.approveChatJoinRequest(chatId, userId);
        logger.info({ chat_id: chatId, user_id: userId }, 'Join request auto-approved');
      } catch (error) {
        logger.error({ error: error.message, chat_id: chatId, user_id: userId }, 'Failed to auto-approve');
      }
    }
  });

  bot.on('my_chat_member', async (ctx) => {
    const chatId = ctx.myChatMember.chat.id;
    const newStatus = ctx.myChatMember.new_chat_member.status;

    logger.info({ chat_id: chatId, new_status: newStatus }, 'My chat member updated');

    if (newStatus === 'kicked' || newStatus === 'left') {
      logger.warn({ chat_id: chatId }, 'Bot was removed from chat');
    } else if (newStatus === 'member') {
      logger.info({ chat_id: chatId }, 'Bot added to chat');
    }
  });

  logger.info('Keyboard handlers registered');
}

async function sendKeywordResponse(ctx, keyword) {
  const response = keyword.response || keyword.reply || keyword.message;
  
  if (!response) {
    return;
  }

  if (keyword.parse_mode === 'HTML') {
    await ctx.reply(response, { parse_mode: 'HTML' });
  } else if (keyword.parse_mode === 'Markdown') {
    await ctx.reply(response, { parse_mode: 'Markdown' });
  } else {
    await ctx.reply(response);
  }

  if (keyword.buttons && keyword.buttons.length > 0) {
    const buttons = keyword.buttons.map(btn => ({
      text: btn.text,
      url: btn.url,
      callback_data: `action:${btn.action}:${btn.value}`
    }));

    await ctx.reply('请选择:', {
      reply_markup: {
        inline_keyboard: buttons
      }
    });
  }
}

async function handleSubscribeAction(ctx, value) {
  const userId = ctx.callbackQuery.from.id;
  
  await ctx.answerCbQuery('订阅成功！', { url: '' });
  logger.info({ user_id: userId, value }, 'User subscribed');
}

async function handleUnsubscribeAction(ctx, value) {
  const userId = ctx.callbackQuery.from.id;
  
  await ctx.answerCbQuery('已取消订阅');
  logger.info({ user_id: userId, value }, 'User unsubscribed');
}

async function handleSettingsAction(ctx, value) {
  await ctx.answerCbQuery('设置已更新');
  logger.info({ value }, 'Settings updated');
}

module.exports = { setupKeyboardHandlers };