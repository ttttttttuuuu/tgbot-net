const { logger } = require('./logger');

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY = 1000;
const DEFAULT_MAX_DELAY = 30000;
const DEFAULT_BACKOFF_MULTIPLIER = 2;

class RetryableError extends Error {
  constructor(message, retryable = true) {
    super(message);
    this.name = 'RetryableError';
    this.retryable = retryable;
  }
}

function isRetryableError(error) {
  if (error instanceof RetryableError) {
    return error.retryable;
  }

  const retryablePatterns = [
    /ECONNREFUSED/,
    /ETIMEDOUT/,
    /ENOTFOUND/,
    /timeout/i,
    /network/i,
    /socket/i,
    /429/,
    /5\d{2}/
  ];

  return retryablePatterns.some(pattern => pattern.test(error.message));
}

function calculateDelay(attempt, baseDelay, maxDelay, multiplier) {
  const delay = Math.min(baseDelay * Math.pow(multiplier, attempt), maxDelay);
  const jitter = Math.random() * 0.3 * delay;
  return Math.floor(delay + jitter);
}

async function retry(
  fn,
  options = {}
) {
  const {
    maxRetries = DEFAULT_MAX_RETRIES,
    baseDelay = DEFAULT_BASE_DELAY,
    maxDelay = DEFAULT_MAX_DELAY,
    multiplier = DEFAULT_BACKOFF_MULTIPLIER,
    onRetry = null,
    shouldRetry = isRetryableError
  } = options;

  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;

      const isLastAttempt = attempt === maxRetries;
      const shouldRetryResult = shouldRetry(error);

      if (isLastAttempt || !shouldRetryResult) {
        logger.error({
          error: error.message,
          attempt,
          max_retries: maxRetries,
          will_retry: false
        }, 'Retry failed');
        
        throw error;
      }

      const delay = calculateDelay(attempt, baseDelay, maxDelay, multiplier);
      
      logger.warn({
        error: error.message,
        attempt: attempt + 1,
        max_retries: maxRetries,
        delay_ms: delay
      }, 'Retrying after error');

      if (onRetry) {
        await onRetry(error, attempt, delay);
      }

      await sleep(delay);
    }
  }

  throw lastError;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createRetryHandler(options = {}) {
  return (fn) => retry(fn, options);
}

function withRetry(options = {}) {
  return (target, propertyKey, descriptor) => {
    const originalMethod = descriptor.value;
    
    descriptor.value = async function (...args) {
      const retryOptions = {
        ...options,
        onRetry: async (error, attempt, delay) => {
          logger.warn({
            method: propertyKey,
            attempt,
            delay,
            error: error.message
          }, 'Method retry');
          
          if (options.onRetry) {
            await options.onRetry.call(this, error, attempt, delay);
          }
        }
      };
      
      return retry(() => originalMethod.apply(this, args), retryOptions);
    };
    
    return descriptor;
  };
}

function createCircuitBreaker(options = {}) {
  const {
    failureThreshold = 5,
    resetTimeout = 30000
  } = options;

  let failures = 0;
  let lastFailureTime = 0;
  let state = 'CLOSED';

  return {
    async execute(fn) {
      if (state === 'OPEN') {
        const timeSinceFailure = Date.now() - lastFailureTime;
        if (timeSinceFailure >= resetTimeout) {
          state = 'HALF_OPEN';
          logger.info('Circuit breaker: OPEN -> HALF_OPEN');
        } else {
          throw new Error('Circuit breaker is OPEN');
        }
      }

      try {
        const result = await fn();
        
        if (state === 'HALF_OPEN') {
          state = 'CLOSED';
          failures = 0;
          logger.info('Circuit breaker: HALF_OPEN -> CLOSED');
        }
        
        return result;
      } catch (error) {
        failures++;
        lastFailureTime = Date.now();

        if (failures >= failureThreshold) {
          state = 'OPEN';
          logger.warn({ failures }, 'Circuit breaker: CLOSED -> OPEN');
        }

        throw error;
      }
    },

    getState() {
      return state;
    },

    reset() {
      failures = 0;
      state = 'CLOSED';
      logger.info('Circuit breaker reset');
    }
  };
}

function withTimeout(promise, timeoutMs, timeoutError = new Error('Operation timed out')) {
  return Promise.race([
    promise,
    new Promise((_, reject) => 
      setTimeout(() => reject(timeoutError), timeoutMs)
    )
  ]);
}

module.exports = {
  retry,
  sleep,
  createRetryHandler,
  withRetry,
  createCircuitBreaker,
  withTimeout,
  RetryableError,
  isRetryableError,
  DEFAULT_MAX_RETRIES,
  DEFAULT_BASE_DELAY,
  DEFAULT_MAX_DELAY
};