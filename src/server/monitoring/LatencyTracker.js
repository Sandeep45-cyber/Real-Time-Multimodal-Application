const Logger = require('../utils/logger');

/**
 * Latency Tracker — Per-stage and end-to-end latency instrumentation.
 *
 * Records timestamps at each pipeline hop and computes:
 *   - Per-stage latency (ms)
 *   - End-to-end latency (ms)
 *   - Rolling percentiles (p50, p90, p99)
 *   - Budget violation detection
 *
 * Uses a sliding window of recent requests to compute percentiles,
 * avoiding unbounded memory growth in long-running processes.
 */
class LatencyTracker {
  /**
   * @param {Object} budget - Per-stage budget thresholds in ms
   * @param {number} windowSize - Max samples to keep per stage (default: 100)
   */
  constructor(budget = {}, windowSize = 100) {
    this.log = new Logger('latency-tracker');
    this.budget = budget;
    this.windowSize = windowSize;

    this._requests = new Map();  // requestId → { stages, startTime }
    this._history = {            // stage → [latency values]
      stt: [],
      llm: [],
      tts: [],
      e2e: [],
    };
    this._violations = [];       // Budget violation events
  }

  /**
   * Start tracking a new request through the pipeline.
   * @param {string} requestId
   */
  startRequest(requestId) {
    this._requests.set(requestId, {
      startTime: this._now(),
      stages: {},
    });
  }

  /**
   * Mark the start of a pipeline stage.
   * @param {string} requestId
   * @param {string} stage - e.g., 'stt', 'llm', 'tts'
   */
  startStage(requestId, stage) {
    const req = this._requests.get(requestId);
    if (!req) return;

    req.stages[stage] = { start: this._now(), end: null, latency: null };
  }

  /**
   * Mark the end of a pipeline stage and compute latency.
   * @param {string} requestId
   * @param {string} stage
   * @returns {{ latency: number, overBudget: boolean } | null}
   */
  endStage(requestId, stage) {
    const req = this._requests.get(requestId);
    if (!req || !req.stages[stage]) return null;

    const stageData = req.stages[stage];
    stageData.end = this._now();
    stageData.latency = stageData.end - stageData.start;

    // Record in history
    this._recordSample(stage, stageData.latency);

    // Check budget
    const budgetMs = this.budget[stage];
    const overBudget = budgetMs ? stageData.latency > budgetMs : false;

    if (overBudget) {
      const violation = {
        requestId,
        stage,
        latency: stageData.latency,
        budget: budgetMs,
        overage: stageData.latency - budgetMs,
        timestamp: Date.now(),
      };
      this._violations.push(violation);
      if (this._violations.length > 100) this._violations = this._violations.slice(-100);
      this.log.warn(`Budget violation: ${stage} took ${stageData.latency}ms (budget: ${budgetMs}ms)`);
    }

    return { latency: stageData.latency, overBudget };
  }

  /**
   * Complete a request and compute end-to-end latency.
   * @param {string} requestId
   * @returns {Object | null} Full timing breakdown
   */
  completeRequest(requestId) {
    const req = this._requests.get(requestId);
    if (!req) return null;

    const endTime = this._now();
    const e2eLatency = endTime - req.startTime;

    this._recordSample('e2e', e2eLatency);

    const breakdown = {
      requestId,
      e2eLatency,
      stages: {},
    };

    for (const [stage, data] of Object.entries(req.stages)) {
      breakdown.stages[stage] = {
        latency: data.latency,
        budget: this.budget[stage] || null,
        overBudget: this.budget[stage] ? data.latency > this.budget[stage] : false,
      };
    }

    // Clean up — don't leak memory
    this._requests.delete(requestId);

    this.log.info(`Request ${requestId.slice(0, 8)} complete: ${e2eLatency}ms`, {
      breakdown: Object.fromEntries(
        Object.entries(breakdown.stages).map(([k, v]) => [k, `${v.latency}ms`])
      ),
    });

    return breakdown;
  }

  /**
   * Get percentile statistics for all stages.
   */
  getPercentiles() {
    const result = {};
    for (const [stage, samples] of Object.entries(this._history)) {
      if (samples.length === 0) {
        result[stage] = { p50: 0, p90: 0, p99: 0, count: 0, avg: 0 };
        continue;
      }

      const sorted = [...samples].sort((a, b) => a - b);
      result[stage] = {
        p50: this._percentile(sorted, 0.5),
        p90: this._percentile(sorted, 0.9),
        p99: this._percentile(sorted, 0.99),
        count: sorted.length,
        avg: Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
        min: sorted[0],
        max: sorted[sorted.length - 1],
      };
    }
    return result;
  }

  /**
   * Get recent budget violations.
   */
  getViolations() {
    return this._violations.slice(-20);
  }

  /**
   * Get current snapshot for dashboard streaming.
   */
  getSnapshot() {
    return {
      percentiles: this.getPercentiles(),
      violations: this.getViolations(),
      budget: this.budget,
      activeRequests: this._requests.size,
    };
  }

  _recordSample(stage, value) {
    if (!this._history[stage]) this._history[stage] = [];
    this._history[stage].push(Math.round(value));
    if (this._history[stage].length > this.windowSize) {
      this._history[stage] = this._history[stage].slice(-this.windowSize);
    }
  }

  _percentile(sorted, p) {
    const idx = Math.ceil(sorted.length * p) - 1;
    return sorted[Math.max(0, idx)];
  }

  _now() {
    return performance.now();
  }

  reset() {
    this._requests.clear();
    for (const key of Object.keys(this._history)) {
      this._history[key] = [];
    }
    this._violations = [];
  }
}

module.exports = LatencyTracker;
