/**
 * DegradationUI — Visual feedback for system health and degradation.
 *
 * Manages:
 *   - Degradation banner (warning / critical)
 *   - Circuit breaker state indicators
 *   - Health score gauge animation
 *   - Toast notifications for state transitions
 */
class DegradationUI {
  constructor() {
    // DOM elements
    this.banner = document.getElementById('degradation-banner');
    this.bannerText = document.getElementById('degradation-text');
    this.healthBadge = document.getElementById('health-badge');
    this.gaugeFill = document.getElementById('gauge-fill');
    this.gaugeNumber = document.getElementById('gauge-number');
    this.toastContainer = document.getElementById('toast-container');

    // Circuit indicators
    this.circuits = {
      stt: {
        item: document.getElementById('circuit-stt'),
        indicator: document.getElementById('indicator-stt'),
        state: document.getElementById('state-stt'),
      },
      llm: {
        item: document.getElementById('circuit-llm'),
        indicator: document.getElementById('indicator-llm'),
        state: document.getElementById('state-llm'),
      },
      tts: {
        item: document.getElementById('circuit-tts'),
        indicator: document.getElementById('indicator-tts'),
        state: document.getElementById('state-tts'),
      },
    };

    this._currentScore = 100;
    this._toastQueue = [];
  }

  /**
   * Update the health gauge with animation.
   */
  updateHealthScore(score, status) {
    this._currentScore = score;

    // Animate gauge
    const circumference = 2 * Math.PI * 60; // r=60
    const offset = circumference - (score / 100) * circumference;
    this.gaugeFill.style.strokeDashoffset = offset;

    // Color the gauge based on score
    if (score >= 80) {
      this.gaugeFill.style.stroke = '#10b981';
      this.gaugeNumber.style.color = '#10b981';
    } else if (score >= 50) {
      this.gaugeFill.style.stroke = '#f59e0b';
      this.gaugeNumber.style.color = '#f59e0b';
    } else {
      this.gaugeFill.style.stroke = '#ef4444';
      this.gaugeNumber.style.color = '#ef4444';
    }

    this.gaugeNumber.textContent = score;

    // Update badge
    this.healthBadge.textContent = status.toUpperCase();
    this.healthBadge.className = `card-badge badge-${
      status === 'healthy' ? 'healthy' :
      status === 'degraded' ? 'warning' : 'critical'
    }`;
  }

  /**
   * Update circuit breaker states from health data.
   */
  updateCircuits(circuitData) {
    if (!circuitData) return;

    for (const [name, data] of Object.entries(circuitData)) {
      const circuit = this.circuits[name];
      if (!circuit) continue;

      const state = data.state.toLowerCase().replace('_', '-');
      const stateText = data.state.replace('_', ' ');

      // Update indicator
      circuit.indicator.className = `circuit-indicator ${state}`;

      // Update state label
      circuit.state.textContent = stateText;
      circuit.state.className = `circuit-state ${state}`;

      // Update item background
      circuit.item.className = `circuit-item ${state === 'closed' ? '' : state}`;
    }
  }

  /**
   * Show/hide/update the degradation banner.
   */
  updateBanner(degraded, fallbacks = [], status = 'degraded') {
    if (!degraded) {
      this.banner.classList.remove('visible', 'critical');
      return;
    }

    this.banner.classList.add('visible');
    if (status === 'critical') {
      this.banner.classList.add('critical');
    } else {
      this.banner.classList.remove('critical');
    }

    const fallbackText = fallbacks.length > 0
      ? `Fallbacks active for: <strong>${fallbacks.join(', ').toUpperCase()}</strong>`
      : 'Some services are experiencing issues.';

    this.bannerText.innerHTML = `<strong>${
      status === 'critical' ? '🔴 Critical' : '⚠️ Degraded'
    } Mode</strong> — ${fallbackText}`;
  }

  /**
   * Show a toast notification.
   */
  showToast(message, type = 'info', duration = 4000) {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    this.toastContainer.appendChild(toast);

    // Auto-remove
    setTimeout(() => {
      toast.classList.add('toast-exit');
      setTimeout(() => toast.remove(), 200);
    }, duration);

    // Limit toast count
    const toasts = this.toastContainer.children;
    if (toasts.length > 5) {
      toasts[0].remove();
    }
  }

  /**
   * Update from full health data.
   */
  updateFromHealth(health) {
    if (!health) return;

    this.updateHealthScore(health.score, health.status);
    this.updateCircuits(health.circuits);

    // Show banner if degraded
    const openCircuits = Object.entries(health.circuits || {})
      .filter(([, c]) => c.state !== 'CLOSED')
      .map(([name]) => name);

    this.updateBanner(
      health.status !== 'healthy',
      openCircuits,
      health.status
    );
  }

  /**
   * Handle a circuit state change event.
   */
  onCircuitChange(data) {
    const { name, from, to } = data;

    // Show toast notification
    if (to === 'OPEN') {
      this.showToast(`⚡ Circuit '${name.toUpperCase()}' tripped — requests will use fallback`, 'error');
    } else if (to === 'HALF_OPEN') {
      this.showToast(`🔄 Circuit '${name.toUpperCase()}' probing recovery...`, 'warning');
    } else if (to === 'CLOSED' && from !== 'CLOSED') {
      this.showToast(`✅ Circuit '${name.toUpperCase()}' recovered — back to normal`, 'success');
    }
  }
}
