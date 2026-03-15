require('dotenv').config();
const { configManager, getConfig } = require('./config');
const { natsService } = require('./services/nats');
const { redisService } = require('./services/redis');
const { telegramService } = require('./services/telegram');
const { setupCommandHandlers } = require('./handlers/command');
const { setupKeyboardHandlers } = require('./handlers/keyboard');
const { startKeywordRefresh, stopKeywordRefresh } = require('./middleware/keyword');
const { messageConsumer } = require('./services/consumer');
const { logger } = require('./utils/logger');

let isShuttingDown = false;

async function main() {
  try {
    logger.info('Starting Telegram Bot Subscription System...');

    const config = configManager.load();
    logger.info('Configuration loaded');

    await natsService.connect(config);
    logger.info('NATS service connected');

    await redisService.connect(config);
    logger.info('Redis service connected');

    const bot = await telegramService.connect(config);
    logger.info('Telegram bot connected');

    setupCommandHandlers(bot, config);
    setupKeyboardHandlers(bot, config);

    startKeywordRefresh(config);

    configManager.watch((newConfig, oldConfig) => {
      logger.info('Configuration changed, applying...');
      if (newConfig.ratelimit !== oldConfig?.ratelimit) {
        logger.info('Rate limit config updated');
      }
    });

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);

    logger.info('System started successfully');

    bot.launch({
      dropPendingUpdates: true
    });

    await messageConsumer.start(config);
    logger.info('Message consumer started');

  } catch (error) {
    logger.error({ error: error.message }, 'Failed to start system');
    process.exit(1);
  }
}

async function shutdown(signal) {
  if (isShuttingDown) {
    logger.warn('Shutdown already in progress');
    return;
  }

  isShuttingDown = true;
  logger.info({ signal }, 'Shutting down...');

  try {
    stopKeywordRefresh();
    
    await telegramService.close();
    logger.info('Telegram bot closed');

    await natsService.close();
    logger.info('NATS service closed');

    await redisService.close();
    logger.info('Redis service closed');

    configManager.stopWatching();
    logger.info('Configuration watcher stopped');

    logger.info('Shutdown complete');
    process.exit(0);
  } catch (error) {
    logger.error({ error: error.message }, 'Error during shutdown');
    process.exit(1);
  }
}

main().catch(error => {
  logger.error({ error: error.message }, 'Unhandled error');
  process.exit(1);
});