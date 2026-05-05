const Logger = require('../utils/logger');

/**
 * Retry policy with exponential backoff and jitter.
 *
 * Key design decisions for real-time audio:
 *   - Very low max retries (1-2) since stale data is worse than no data
 *   - Jitter prevents retry storms under concurrent load
 *   - Respects circuit breaker state (won't retry if circuit is OPEN)
 *   - Distinguishes transient vs permanent errors
 */
class RetryPolicy {
  /**
   * @param {Object} options
   * @param {number} options.maxRetries - Maximum retry attempts (default: 1)
   * @param {number} options.baseDelay - Base delay in ms (default: 100)
   * @param {number} options.maxDelay - Maximum delay in ms (default: 1000)
   * @param {number} options.jitterFactor - Jitter multiplier 0-1 (default: 0.3)
   * @param {Function} options.isRetryable - Predicate: should this error be retried?
   */
  constructor(options = {}) {
    this.maxRetries = options.maxRetries ?? 1;
    this.baseDelay = options.baseDelay ?? 100;
    this.maxDelay = options.maxDelay ?? 1000;
    this.jitterFactor = options.jitterFactor ?? 0.3;
    this.isRetryable = options.isRetryable ?? RetryPolicy.defaultIsRetryable;
    this.log = new Logger('retry-policy');

    this._metrics = { attempts: 0, successes: 0, exhausted: 0 };
  }

  /**
   * Execute a function with retry logic.
   *
   * @param {Function} fn - Async function to execute
   * @param  {...any} args - Arguments to pass
   * @returns {Promise<any>}
   */
  async execute(fn, ...args) {
    let lastError;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      this._metrics.attempts++;

      try {
        const result = await fn(...args);
        this._metrics.successes++;
        return result;
      } catch (error) {
        lastError = error;

        // Don't retry circuit-open errors or non-retryable errors
        if (error.isCircuitOpen || !this.isRetryable(error)) {
          throw error;
        }

        if (attempt < this.maxRetries) {
          const delay = this._calculateDelay(attempt);
          this.log.warn(`Retry ${attempt + 1}/${this.maxRetries} after ${delay}ms`, {
            error: error.message,
          });
          await this._sleep(delay);
        }
      }
    }

    this._metrics.exhausted++;
    this.log.error(`All ${this.maxRetries} retries exhausted`, { error: lastError.message });
    throw lastError;
  }

  /**
   * Exponential backoff with decorrelated jitter
   */
  _calculateDelay(attempt) {
    const exponential = this.baseDelay * Math.pow(2, attempt);
    const capped = Math.min(exponential, this.maxDelay);
    const jitter = capped * this.jitterFactor * Math.random();
    return Math.round(capped + jitter);
  }

  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  get metrics() {
    return { ...this._metrics };
  }

  /**
   * Default retryable check: retry transient network/timeout errors
   */
  static defaultIsRetryable(error) {
    if (error.isCircuitOpen) return false;
    if (error.isTimeout) return true;
    if (error.code === 'ECONNRESET' || error.code === 'ECONNREFUSED') return true;
    if (error.code === 'ETIMEDOUT') return true;
    return false;
  }
}

module.exports = RetryPolicy;
