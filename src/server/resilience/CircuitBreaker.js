const { EventEmitter } = require('events');
const Logger = require('../utils/logger');

/**
 * Circuit Breaker Pattern Implementation
 * 
 * States:
 *   CLOSED   → Normal operation. Requests pass through. Failures are counted.
 *   OPEN     → Circuit tripped. All requests are rejected immediately (fail-fast).
 *   HALF_OPEN → Recovery probe. A limited number of requests are allowed through
 *               to test if the downstream service has recovered.
 *
 * Transitions:
 *   CLOSED → OPEN:       When failure count reaches threshold within the sliding window
 *   OPEN → HALF_OPEN:    After resetTimeout elapses
 *   HALF_OPEN → CLOSED:  When a probe request succeeds
 *   HALF_OPEN → OPEN:    When a probe request fails
 */

const States = {
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
};

class CircuitBreaker extends EventEmitter {
  /**
   * @param {string} name - Name of the protected service
   * @param {Object} options
   * @param {number} options.failureThreshold - Failures before tripping (default: 5)
   * @param {number} options.resetTimeout - Ms before OPEN → HALF_OPEN (default: 30000)
   * @param {number} options.halfOpenMax - Max probe requests in HALF_OPEN (default: 3)
   * @param {number} options.windowSize - Sliding window size in ms (default: 60000)
   * @param {Function} options.fallback - Fallback function when circuit is OPEN
   */
  constructor(name, options = {}) {
    super();
    this.name = name;
    this.log = new Logger(`circuit-breaker:${name}`);

    this.failureThreshold = options.failureThreshold ?? 5;
    this.resetTimeout = options.resetTimeout ?? 30000;
    this.halfOpenMax = options.halfOpenMax ?? 3;
    this.windowSize = options.windowSize ?? 60000;
    this.fallback = options.fallback ?? null;

    // State
    this._state = States.CLOSED;
    this._failures = [];         // Timestamps of failures (sliding window)
    this._successCount = 0;
    this._failureCount = 0;
    this._lastFailureTime = null;
    this._openedAt = null;
    this._halfOpenAttempts = 0;
    this._resetTimer = null;

    // Metrics
    this._stateHistory = [];
    this._totalRequests = 0;
    this._totalSuccesses = 0;
    this._totalFailures = 0;
    this._totalRejections = 0;
    this._totalFallbacks = 0;

    this._recordStateChange(States.CLOSED);
  }

  get state() {
    return this._state;
  }

  get metrics() {
    return {
      name: this.name,
      state: this._state,
      totalRequests: this._totalRequests,
      totalSuccesses: this._totalSuccesses,
      totalFailures: this._totalFailures,
      totalRejections: this._totalRejections,
      totalFallbacks: this._totalFallbacks,
      windowFailures: this._getWindowFailureCount(),
      failureThreshold: this.failureThreshold,
      lastFailureTime: this._lastFailureTime,
      stateHistory: this._stateHistory.slice(-10),
    };
  }

  /**
   * Execute a function through the circuit breaker.
   * @param {Function} fn - Async function to execute
   * @param  {...any} args - Arguments to pass to fn
   * @returns {Promise<any>}
   */
  async execute(fn, ...args) {
    this._totalRequests++;

    // O(1) state check — critical for real-time performance
    if (this._state === States.OPEN) {
      return this._handleRejection(...args);
    }

    if (this._state === States.HALF_OPEN && this._halfOpenAttempts >= this.halfOpenMax) {
      return this._handleRejection(...args);
    }

    if (this._state === States.HALF_OPEN) {
      this._halfOpenAttempts++;
    }

    try {
      const result = await fn(...args);
      this._onSuccess();
      return result;
    } catch (error) {
      this._onFailure(error);
      throw error;
    }
  }

  /**
   * Record a successful execution
   */
  _onSuccess() {
    this._totalSuccesses++;
    this._successCount++;

    if (this._state === States.HALF_OPEN) {
      this.log.info('Probe succeeded, closing circuit');
      this._transitionTo(States.CLOSED);
    }
  }

  /**
   * Record a failed execution
   */
  _onFailure(error) {
    this._totalFailures++;
    this._failureCount++;
    this._lastFailureTime = Date.now();
    this._failures.push(this._lastFailureTime);

    this.log.warn(`Failure recorded: ${error.message}`, {
      windowFailures: this._getWindowFailureCount(),
      threshold: this.failureThreshold,
    });

    if (this._state === States.HALF_OPEN) {
      this.log.warn('Probe failed, re-opening circuit');
      this._transitionTo(States.OPEN);
      return;
    }

    if (this._state === States.CLOSED && this._getWindowFailureCount() >= this.failureThreshold) {
      this.log.error(`Failure threshold reached (${this.failureThreshold}), opening circuit`);
      this._transitionTo(States.OPEN);
    }
  }

  /**
   * Handle a rejected request (circuit is OPEN)
   */
  async _handleRejection(...args) {
    this._totalRejections++;
    this.log.debug('Request rejected — circuit is OPEN');

    if (this.fallback) {
      this._totalFallbacks++;
      this.log.info('Executing fallback');
      return this.fallback(...args);
    }

    throw new CircuitOpenError(this.name);
  }

  /**
   * Transition to a new state
   */
  _transitionTo(newState) {
    const oldState = this._state;
    this._state = newState;
    this._recordStateChange(newState);

    this.log.info(`State transition: ${oldState} → ${newState}`);
    this.emit('stateChange', { name: this.name, from: oldState, to: newState, timestamp: Date.now() });

    if (newState === States.OPEN) {
      this._halfOpenAttempts = 0;
      this._scheduleReset();
    }

    if (newState === States.CLOSED) {
      this._failures = [];
      this._successCount = 0;
      this._failureCount = 0;
      this._halfOpenAttempts = 0;
      if (this._resetTimer) {
        clearTimeout(this._resetTimer);
        this._resetTimer = null;
      }
    }
  }

  /**
   * Schedule transition from OPEN → HALF_OPEN
   */
  _scheduleReset() {
    if (this._resetTimer) clearTimeout(this._resetTimer);
    this._openedAt = Date.now();

    this._resetTimer = setTimeout(() => {
      if (this._state === States.OPEN) {
        this.log.info('Reset timeout elapsed, transitioning to HALF_OPEN');
        this._transitionTo(States.HALF_OPEN);
      }
    }, this.resetTimeout);

    // Don't hold the process open
    if (this._resetTimer.unref) this._resetTimer.unref();
  }

  /**
   * Count failures within the sliding window
   */
  _getWindowFailureCount() {
    const now = Date.now();
    const windowStart = now - this.windowSize;
    this._failures = this._failures.filter(t => t > windowStart);
    return this._failures.length;
  }

  _recordStateChange(state) {
    this._stateHistory.push({ state, timestamp: Date.now() });
    if (this._stateHistory.length > 50) {
      this._stateHistory = this._stateHistory.slice(-50);
    }
  }

  /**
   * Force the circuit into a specific state (for testing/admin)
   */
  forceState(state) {
    if (!States[state]) throw new Error(`Invalid state: ${state}`);
    this._transitionTo(state);
  }

  /**
   * Clean up timers
   */
  destroy() {
    if (this._resetTimer) {
      clearTimeout(this._resetTimer);
      this._resetTimer = null;
    }
    this.removeAllListeners();
  }
}

class CircuitOpenError extends Error {
  constructor(circuitName) {
    super(`Circuit breaker '${circuitName}' is OPEN — request rejected`);
    this.name = 'CircuitOpenError';
    this.circuitName = circuitName;
    this.isCircuitOpen = true;
  }
}

CircuitBreaker.States = States;
CircuitBreaker.CircuitOpenError = CircuitOpenError;

module.exports = CircuitBreaker;
