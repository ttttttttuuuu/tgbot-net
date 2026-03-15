const fs = require('fs');
const path = require('path');
const yaml = require('yaml');
const chokidar = require('chokidar');
const { logger } = require('../utils/logger');

class ConfigManager {
  constructor() {
    this.config = null;
    this.configPath = process.env.CONFIG_PATH || path.join(__dirname, '../../config.yaml');
    this.watcher = null;
  }

  load() {
    try {
      const configFile = fs.readFileSync(this.configPath, 'utf8');
      this.config = this._parseConfig(configFile);
      logger.info({ configPath: this.configPath }, 'Configuration loaded successfully');
      return this.config;
    } catch (error) {
      logger.error({ error: error.message, configPath: this.configPath }, 'Failed to load configuration');
      throw error;
    }
  }

  _parseConfig(configString) {
    const config = yaml.parse(configString);
    return this._interpolateEnvVars(config);
  }

  _interpolateEnvVars(obj) {
    if (typeof obj === 'string') {
      return obj.replace(/\$\{(\w+)\}/g, (_, key) => process.env[key] || '');
    }
    if (Array.isArray(obj)) {
      return obj.map(item => this._interpolateEnvVars(item));
    }
    if (obj && typeof obj === 'object') {
      const result = {};
      for (const [key, value] of Object.entries(obj)) {
        result[key] = this._interpolateEnvVars(value);
      }
      return result;
    }
    return obj;
  }

  watch(callback) {
    this.watcher = chokidar.watch(this.configPath, {
      persistent: true,
      ignoreInitial: true
    });

    this.watcher.on('change', () => {
      logger.info('Configuration file changed, reloading...');
      try {
        const oldConfig = this.config;
        this.load();
        callback(this.config, oldConfig);
        logger.info('Configuration hot-reloaded successfully');
      } catch (error) {
        logger.error({ error: error.message }, 'Failed to hot-reload configuration');
      }
    });

    return this.watcher;
  }

  stopWatching() {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  get(key, defaultValue = null) {
    if (!this.config) {
      this.load();
    }
    return key.split('.').reduce((obj, k) => obj?.[k], this.config) ?? defaultValue;
  }

  getAll() {
    if (!this.config) {
      this.load();
    }
    return this.config;
  }
}

const configManager = new ConfigManager();

module.exports = {
  configManager,
  getConfig: () => configManager.getAll(),
  getConfigValue: (key, defaultValue) => configManager.get(key, defaultValue)
};