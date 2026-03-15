const { Telegraf, session } = require('telegraf');
const { logger } = require('../utils/logger');
const { createRetryHandler } = require('../utils/retry');

class TelegramService {
  constructor() {
    this.bot = null;
    this.botInfo = null;
  }

  async connect(config) {
    const token = config.bot?.token || process.env.TG_BOT_TOKEN;
    
    if (!token) {
      throw new Error('Telegram bot token not provided');
    }

    this.bot = new Telegraf(token, {
      telegram: {
        apiRoot: config.bot?.apiRoot || 'https://api.telegram.org'
      }
    });

    try {
      this.botInfo = await this.bot.telegram.getMe();
      logger.info({ 
        bot_id: this.botInfo.id, 
        bot_name: this.botInfo.first_name,
        username: this.botInfo.username 
      }, 'Telegram bot connected');
    } catch (error) {
      logger.error({ error: error.message }, 'Failed to get bot info');
      throw error;
    }

    this.bot.catch((err, ctx) => {
      logger.error({ 
        error: err.message, 
        chat_id: ctx?.chat?.id,
        user_id: ctx?.from?.id 
      }, 'Bot error caught');
    });

    return this.bot;
  }

  async sendMessage(chatId, text, options = {}) {
    const { parse_mode = 'HTML', disable_web_page_preview = false, reply_markup = null } = options;
    
    const retryHandler = createRetryHandler({
      maxRetries: 3,
      baseDelay: 1000,
      maxDelay: 10000
    });

    return retryHandler(async () => {
      try {
        const result = await this.bot.telegram.sendMessage(chatId, text, {
          parse_mode,
          disable_web_page_preview,
          reply_markup
        });
        
        logger.debug({ chat_id: chatId, message_id: result.message_id }, 'Message sent');
        return result;
      } catch (error) {
        logger.error({ 
          error: error.message, 
          chat_id: chatId 
        }, 'Failed to send message');
        throw error;
      }
    });
  }

  async sendPhoto(chatId, photo, caption = '', options = {}) {
    const retryHandler = createRetryHandler({
      maxRetries: 3,
      baseDelay: 1000
    });

    return retryHandler(async () => {
      try {
        const result = await this.bot.telegram.sendPhoto(chatId, photo, {
          caption,
          parse_mode: 'HTML',
          ...options
        });
        
        logger.debug({ chat_id: chatId, photo_id: result.photo?.[0]?.file_id }, 'Photo sent');
        return result;
      } catch (error) {
        logger.error({ error: error.message, chat_id: chatId }, 'Failed to send photo');
        throw error;
      }
    });
  }

  async sendMediaGroup(chatId, media) {
    const retryHandler = createRetryHandler({
      maxRetries: 3,
      baseDelay: 1000
    });

    return retryHandler(async () => {
      try {
        const result = await this.bot.telegram.sendMediaGroup(chatId, media);
        logger.debug({ chat_id: chatId, media_count: media.length }, 'Media group sent');
        return result;
      } catch (error) {
        logger.error({ error: error.message, chat_id: chatId }, 'Failed to send media group');
        throw error;
      }
    });
  }

  async answerCallbackQuery(callbackQueryId, text = '', options = {}) {
    try {
      await this.bot.telegram.answerCallbackQuery(callbackQueryId, {
        text,
        ...options
      });
      return true;
    } catch (error) {
      logger.error({ error: error.message, callback_query_id: callbackQueryId }, 'Failed to answer callback query');
      return false;
    }
  }

  async approveChatJoinRequest(chatId, userId) {
    const retryHandler = createRetryHandler({
      maxRetries: 2,
      baseDelay: 500
    });

    return retryHandler(async () => {
      try {
        await this.bot.telegram.approveChatJoinRequest(chatId, userId);
        logger.info({ chat_id: chatId, user_id: userId }, 'Chat join request approved');
        return true;
      } catch (error) {
        logger.error({ error: error.message, chat_id: chatId, user_id: userId }, 'Failed to approve join request');
        throw error;
      }
    });
  }

  async declineChatJoinRequest(chatId, userId) {
    try {
      await this.bot.telegram.declineChatJoinRequest(chatId, userId);
      logger.info({ chat_id: chatId, user_id: userId }, 'Chat join request declined');
      return true;
    } catch (error) {
      logger.error({ error: error.message, chat_id: chatId, user_id: userId }, 'Failed to decline join request');
      return false;
    }
  }

  async getChat(chatId) {
    try {
      return await this.bot.telegram.getChat(chatId);
    } catch (error) {
      logger.error({ error: error.message, chat_id: chatId }, 'Failed to get chat');
      return null;
    }
  }

  async getChatAdministrators(chatId) {
    try {
      return await this.bot.telegram.getChatAdministrators(chatId);
    } catch (error) {
      logger.error({ error: error.message, chat_id: chatId }, 'Failed to get administrators');
      return [];
    }
  }

  async getChatMember(chatId, userId) {
    try {
      return await this.bot.telegram.getChatMember(chatId, userId);
    } catch (error) {
      logger.error({ error: error.message, chat_id: chatId, user_id: userId }, 'Failed to get chat member');
      return null;
    }
  }

  async leaveChat(chatId) {
    try {
      await this.bot.telegram.leaveChat(chatId);
      logger.info({ chat_id: chatId }, 'Left chat');
      return true;
    } catch (error) {
      logger.error({ error: error.message, chat_id: chatId }, 'Failed to leave chat');
      return false;
    }
  }

  getBot() {
    return this.bot;
  }

  getBotInfo() {
    return this.botInfo;
  }

  async close() {
    if (this.bot) {
      await this.bot.stop();
      logger.info('Telegram bot stopped');
    }
  }
}

const telegramService = new TelegramService();

module.exports = { telegramService };