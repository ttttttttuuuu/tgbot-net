const pino = require('pino');
const { v4: uuidv4 } = require('uuid');

const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const PRETTY_PRINT = process.env.NODE_ENV !== 'production';

const logger = pino({
  level: LOG_LEVEL,
  transport: PRETTY_PRINT ? {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'SYS:standard',
      ignore: 'pid,hostname'
    }
  } : undefined,
  formatters: {
    level: (label) => {
      return { level: label };
    }
  },
  serializers: {
    err: pino.stdSerializers.err,
    req: (req) => ({
      method: req.method,
      url: req.url
    })
  },
  base: {
    service: 'telegram-bot',
    version: '1.0.0'
  },
  timestamp: () => `,"time":"${new Date().toISOString()}"`
});

function createChildLogger(context) {
  return logger.child(context);
}

function addTraceId(obj = {}) {
  return {
    ...obj,
    trace_id: obj.trace_id || uuidv4()
  };
}

function logRequest(logger, req, res = null) {
  const logObj = {
    method: req.method,
    url: req.url,
    headers: req.headers
  };
  
  if (res) {
    logObj.status = res.statusCode;
  }
  
  logger.info(logObj);
}

function logError(logger, error, context = {}) {
  logger.error({
    err: error,
    ...context,
    error_message: error.message,
    error_stack: error.stack
  }, 'Error occurred');
}

function logPerformance(logger, startTime, context = {}) {
  const duration = Date.now() - startTime;
  logger.info({
    ...context,
    duration_ms: duration
  }, 'Operation completed');
}

function createOperationLogger(logger, operationName) {
  return {
    start: (context = {}) => {
      const startTime = Date.now();
      logger.info({ 
        operation: operationName, 
        ...context 
      }, 'Operation started');
      
      return {
        end: (result, context = {}) => {
          const duration = Date.now() - startTime;
          logger.info({
            operation: operationName,
            duration_ms: duration,
            ...context,
            result
          }, 'Operation completed');
        },
        error: (error, context = {}) => {
          const duration = Date.now() - startTime;
          logger.error({
            operation: operationName,
            duration_ms: duration,
            ...context,
            error: error.message
          }, 'Operation failed');
        }
      };
    }
  };
}

module.exports = {
  logger,
  createChildLogger,
  addTraceId,
  logRequest,
  logError,
  logPerformance,
  createOperationLogger
};