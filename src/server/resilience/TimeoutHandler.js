const Logger = require('../utils/logger');

/**
 * Per-stage timeout handler using AbortController for cancellation.
 *
 * In a real-time audio pipeline, stale responses are worse than no response.
 * This handler enforces strict per-stage timeouts derived from the latency budget
 * and properly cancels in-flight work via AbortSignal.
 */
class TimeoutHandler {
  constructor() {
    this.log = new Logger('timeout-handler');
    this._metrics = new Map(); // stage → { timeouts, total }
  }

  /**
   * Execute an async function with a timeout.
   *
   * @param {string} stage - Pipeline stage name for metrics
   * @param {Function} fn - Async function. Receives { signal } as last arg.
   * @param {number} timeoutMs - Maximum allowed execution time
   * @param {Array} args - Additional arguments for fn
   * @returns {Promise<any>}
   */
  async executeWithTimeout(stage, fn, timeoutMs, ...args) {
    if (!this._metrics.has(stage)) {
      this._metrics.set(stage, { timeouts: 0, total: 0 });
    }

    const metrics = this._metrics.get(stage);
    metrics.total++;

    const controller = new AbortController();
    const { signal } = controller;

    const timeoutPromise = new Promise((_, reject) => {
      const timer = setTimeout(() => {
        controller.abort();
        metrics.timeouts++;
        const error = new TimeoutError(stage, timeoutMs);
        this.log.warn(`Timeout in stage '${stage}' after ${timeoutMs}ms`, {
          timeoutRate: `${metrics.timeouts}/${metrics.total}`,
        });
        reject(error);
      }, timeoutMs);

      // Don't hold process open
      if (timer.unref) timer.unref();

      // Store timer ref on signal for cleanup
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    });

    const workPromise = fn(...args, { signal });

    try {
      const result = await Promise.race([workPromise, timeoutPromise]);
      return result;
    } catch (error) {
      // Ensure abort fires even if work threw non-timeout error
      if (!signal.aborted) controller.abort();
      throw error;
    }
  }

  /**
   * Get timeout metrics per stage
   */
  getMetrics() {
    const result = {};
    for (const [stage, data] of this._metrics) {
      result[stage] = {
        ...data,
        timeoutRate: data.total > 0 ? (data.timeouts / data.total * 100).toFixed(1) + '%' : '0%',
      };
    }
    return result;
  }

  reset() {
    this._metrics.clear();
  }
}

class TimeoutError extends Error {
  constructor(stage, timeoutMs) {
    super(`Stage '${stage}' timed out after ${timeoutMs}ms`);
    this.name = 'TimeoutError';
    this.stage = stage;
    this.timeoutMs = timeoutMs;
    this.isTimeout = true;
  }
}

TimeoutHandler.TimeoutError = TimeoutError;

module.exports = TimeoutHandler;
