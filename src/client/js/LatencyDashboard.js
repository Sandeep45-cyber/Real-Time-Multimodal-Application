/**
 * LatencyDashboard — Real-time pipeline latency visualization.
 *
 * Updates:
 *   - Pipeline flow stage indicators (active/complete/error)
 *   - Per-stage latency bars with budget markers
 *   - Percentile statistics (p50, p90, p99)
 *   - End-to-end latency badge
 */
class LatencyDashboard {
  constructor() {
    // Cache DOM elements
    this.stages = {
      capture: document.getElementById('stage-capture'),
      stt: document.getElementById('stage-stt'),
      llm: document.getElementById('stage-llm'),
      tts: document.getElementById('stage-tts'),
      playback: document.getElementById('stage-playback'),
    };

    this.arrows = {
      1: document.getElementById('arrow-1'),
      2: document.getElementById('arrow-2'),
      3: document.getElementById('arrow-3'),
      4: document.getElementById('arrow-4'),
    };

    this.bars = {
      stt: {
        fill: document.getElementById('bar-stt-fill'),
        value: document.getElementById('bar-stt-value'),
        budget: document.getElementById('bar-stt-budget'),
      },
      llm: {
        fill: document.getElementById('bar-llm-fill'),
        value: document.getElementById('bar-llm-value'),
        budget: document.getElementById('bar-llm-budget'),
      },
      tts: {
        fill: document.getElementById('bar-tts-fill'),
        value: document.getElementById('bar-tts-value'),
        budget: document.getElementById('bar-tts-budget'),
      },
      e2e: {
        fill: document.getElementById('bar-e2e-fill'),
        value: document.getElementById('bar-e2e-value'),
      },
    };

    this.percentiles = {
      p50: document.getElementById('p50-value'),
      p90: document.getElementById('p90-value'),
      p99: document.getElementById('p99-value'),
      violations: document.getElementById('violation-count'),
    };

    this.e2eBadge = document.getElementById('e2e-latency');
    this._budget = {};
    this._activeStageIdx = -1;
  }

  /**
   * Set budget configuration for budget markers.
   */
  setBudget(budget) {
    this._budget = budget;

    // Position budget markers on bars
    const maxDisplay = {
      stt: budget.stt * 2,
      llm: budget.llm * 1.5,
      tts: budget.tts * 2,
    };

    for (const [stage, max] of Object.entries(maxDisplay)) {
      if (this.bars[stage]?.budget && budget[stage]) {
        const pct = Math.min(100, (budget[stage] / max) * 100);
        this.bars[stage].budget.style.left = pct + '%';
      }
    }
  }

  /**
   * Highlight the currently active pipeline stage.
   */
  setActiveStage(stage) {
    const stageOrder = ['capture', 'stt', 'llm', 'tts', 'playback'];
    const idx = stageOrder.indexOf(stage);

    // Reset all stages
    for (const [name, el] of Object.entries(this.stages)) {
      el.classList.remove('active', 'complete', 'error');
    }
    for (const [, el] of Object.entries(this.arrows)) {
      el.classList.remove('active');
    }

    if (idx < 0) return;

    // Mark previous stages as complete
    for (let i = 0; i < idx; i++) {
      this.stages[stageOrder[i]].classList.add('complete');
      if (this.arrows[i + 1]) this.arrows[i + 1].classList.remove('active');
    }

    // Mark current as active
    this.stages[stage].classList.add('active');
    if (this.arrows[idx]) this.arrows[idx].classList.add('active');
    this._activeStageIdx = idx;
  }

  /**
   * Mark a stage as complete with its latency.
   */
  completeStage(stage, latencyMs) {
    if (this.stages[stage]) {
      this.stages[stage].classList.remove('active');
      this.stages[stage].classList.add('complete');

      const latencyEl = this.stages[stage].querySelector('.pipeline-stage-latency');
      if (latencyEl) {
        latencyEl.textContent = `${Math.round(latencyMs)}ms`;
      }
    }
  }

  /**
   * Mark a stage as errored.
   */
  errorStage(stage) {
    if (this.stages[stage]) {
      this.stages[stage].classList.remove('active', 'complete');
      this.stages[stage].classList.add('error');

      const latencyEl = this.stages[stage].querySelector('.pipeline-stage-latency');
      if (latencyEl) latencyEl.textContent = 'ERR';
    }
  }

  /**
   * Update a latency bar.
   */
  updateBar(stage, latencyMs) {
    const bar = this.bars[stage];
    if (!bar) return;

    // Determine max scale for the bar
    const maxMs = stage === 'e2e' ? 3000 :
                  stage === 'llm' ? this._budget.llm * 1.5 :
                  (this._budget[stage] || 500) * 2;

    const pct = Math.min(100, (latencyMs / maxMs) * 100);
    const budgetMs = this._budget[stage];

    // Color coding
    let colorClass = 'good';
    if (budgetMs) {
      if (latencyMs > budgetMs) colorClass = 'over';
      else if (latencyMs > budgetMs * 0.75) colorClass = 'warn';
    }

    bar.fill.style.width = pct + '%';
    bar.fill.className = `latency-bar-fill ${colorClass}`;
    bar.value.textContent = `${Math.round(latencyMs)} ms`;

    // Color the value text
    bar.value.className = `latency-bar-value ${
      colorClass === 'over' ? 'text-critical' :
      colorClass === 'warn' ? 'text-warning' : ''
    }`;
  }

  /**
   * Update the full pipeline timing from a completed request.
   */
  updateFromResult(timing) {
    if (!timing) return;

    // Update per-stage bars
    for (const [stage, data] of Object.entries(timing.stages || {})) {
      if (data.latency != null) {
        this.updateBar(stage, data.latency);
        this.completeStage(stage, data.latency);
      }
    }

    // Update e2e bar
    if (timing.e2eLatency != null) {
      this.updateBar('e2e', timing.e2eLatency);
      this.e2eBadge.textContent = `${Math.round(timing.e2eLatency)} ms`;

      // Badge color
      const total = this._budget.stt + this._budget.llm + this._budget.tts;
      if (timing.e2eLatency > total) {
        this.e2eBadge.className = 'card-badge badge-critical';
      } else if (timing.e2eLatency > total * 0.75) {
        this.e2eBadge.className = 'card-badge badge-warning';
      } else {
        this.e2eBadge.className = 'card-badge badge-healthy';
      }
    }

    // Mark capture and playback as complete
    this.completeStage('capture', 20);
    this.completeStage('playback', 20);
  }

  /**
   * Update percentile statistics.
   */
  updatePercentiles(data) {
    if (!data) return;

    const e2e = data.percentiles?.e2e;
    if (e2e) {
      this.percentiles.p50.textContent = e2e.p50 || '—';
      this.percentiles.p90.textContent = e2e.p90 || '—';
      this.percentiles.p99.textContent = e2e.p99 || '—';
    }

    if (data.violations) {
      this.percentiles.violations.textContent = data.violations.length;
    }
  }

  /**
   * Reset all stages and bars.
   */
  reset() {
    for (const [, el] of Object.entries(this.stages)) {
      el.classList.remove('active', 'complete', 'error');
      const latencyEl = el.querySelector('.pipeline-stage-latency');
      if (latencyEl) latencyEl.textContent = '—';
    }

    for (const [, el] of Object.entries(this.arrows)) {
      el.classList.remove('active');
    }

    for (const [, bar] of Object.entries(this.bars)) {
      bar.fill.style.width = '0%';
      bar.fill.className = 'latency-bar-fill good';
      bar.value.textContent = '— ms';
    }

    this.e2eBadge.textContent = '— ms';
    this.e2eBadge.className = 'card-badge badge-info';
  }
}
