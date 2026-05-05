const Logger = require('../utils/logger');

/**
 * Health Monitor — Aggregates system health from pipeline components.
 *
 * Computes a composite health score (0-100) based on:
 *   - Circuit breaker states
 *   - Latency percentile trends
 *   - Timeout frequency
 *   - Active connection count
 *
 * Broadcasts health updates to connected clients periodically.
 */
class HealthMonitor {
  /**
   * @param {Object} options
   * @param {number} options.broadcastInterval - Ms between health broadcasts (default: 2000)
   */
  constructor(options = {}) {
    this.log = new Logger('health-monitor');
    this.broadcastInterval = options.broadcastInterval ?? 2000;

    this._circuitBreakers = new Map();
    this._latencyTracker = null;
    this._timeoutHandler = null;
    this._broadcastTimer = null;
    this._broadcastFn = null;
    this._connectionCount = 0;
  }

  /**
   * Register components for monitoring.
   */
  registerCircuitBreaker(name, cb) {
    this._circuitBreakers.set(name, cb);
    cb.on('stateChange', (event) => {
      this.log.info(`Circuit '${event.name}': ${event.from} → ${event.to}`);
      // Immediately broadcast on state change
      if (this._broadcastFn) {
        this._broadcastFn(this.getHealth());
      }
    });
  }

  registerLatencyTracker(tracker) {
    this._latencyTracker = tracker;
  }

  registerTimeoutHandler(handler) {
    this._timeoutHandler = handler;
  }

  setConnectionCount(count) {
    this._connectionCount = count;
  }

  /**
   * Start periodic health broadcasts.
   * @param {Function} broadcastFn - Called with health data
   */
  startBroadcasting(broadcastFn) {
    this._broadcastFn = broadcastFn;
    this._broadcastTimer = setInterval(() => {
      broadcastFn(this.getHealth());
    }, this.broadcastInterval);

    if (this._broadcastTimer.unref) this._broadcastTimer.unref();
  }

  stopBroadcasting() {
    if (this._broadcastTimer) {
      clearInterval(this._broadcastTimer);
      this._broadcastTimer = null;
    }
  }

  /**
   * Compute the current system health.
   * @returns {Object}
   */
  getHealth() {
    const circuitStates = {};
    let circuitScore = 100;

    for (const [name, cb] of this._circuitBreakers) {
      const metrics = cb.metrics;
      circuitStates[name] = metrics;

      // Score deductions
      switch (metrics.state) {
        case 'OPEN':
          circuitScore -= 30;
          break;
        case 'HALF_OPEN':
          circuitScore -= 15;
          break;
      }
    }

    // Latency health
    let latencyScore = 100;
    let percentiles = null;
    if (this._latencyTracker) {
      percentiles = this._latencyTracker.getPercentiles();
      const violations = this._latencyTracker.getViolations();

      // Deduct for recent violations
      const recentViolations = violations.filter(v => Date.now() - v.timestamp < 30000);
      latencyScore -= Math.min(50, recentViolations.length * 5);
    }

    // Timeout health
    let timeoutMetrics = null;
    let timeoutScore = 100;
    if (this._timeoutHandler) {
      timeoutMetrics = this._timeoutHandler.getMetrics();
      for (const [stage, data] of Object.entries(timeoutMetrics)) {
        const rate = data.total > 0 ? data.timeouts / data.total : 0;
        if (rate > 0.1) timeoutScore -= 20;
        else if (rate > 0.05) timeoutScore -= 10;
      }
    }

    // Composite score (weighted average)
    const compositeScore = Math.max(0, Math.min(100, Math.round(
      circuitScore * 0.4 + latencyScore * 0.4 + timeoutScore * 0.2
    )));

    const status = compositeScore >= 80 ? 'healthy' :
                   compositeScore >= 50 ? 'degraded' : 'critical';

    return {
      score: compositeScore,
      status,
      timestamp: Date.now(),
      connections: this._connectionCount,
      circuits: circuitStates,
      latency: percentiles ? {
        percentiles,
        violations: this._latencyTracker.getViolations().slice(-5),
      } : null,
      timeouts: timeoutMetrics,
    };
  }

  /**
   * Express middleware for /health endpoint.
   */
  healthEndpoint() {
    return (req, res) => {
      const health = this.getHealth();
      const statusCode = health.status === 'healthy' ? 200 :
                         health.status === 'degraded' ? 200 : 503;
      res.status(statusCode).json(health);
    };
  }

  destroy() {
    this.stopBroadcasting();
    this._circuitBreakers.clear();
  }
}

module.exports = HealthMonitor;
