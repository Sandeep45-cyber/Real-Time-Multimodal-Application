/**
 * WaveformVisualizer — Canvas-based real-time audio waveform rendering.
 *
 * Uses AnalyserNode data to draw smooth, gradient-colored waveforms
 * at 60fps via requestAnimationFrame.
 */
class WaveformVisualizer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {Object} options
   * @param {string} options.color - Primary waveform color
   * @param {string} options.glowColor - Glow color
   * @param {number} options.lineWidth - Waveform line width
   */
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.analyser = null;
    this.isRunning = false;
    this._animationId = null;
    this._dataArray = null;

    // Style
    this.color = options.color || '#6366f1';
    this.glowColor = options.glowColor || 'rgba(99, 102, 241, 0.3)';
    this.lineWidth = options.lineWidth || 2;

    // Idle animation
    this._idlePhase = 0;
    this._level = 0;
    this._targetLevel = 0;

    this._resizeCanvas();
    window.addEventListener('resize', () => this._resizeCanvas());
  }

  /**
   * Set the AnalyserNode to visualize.
   */
  setAnalyser(analyser) {
    this.analyser = analyser;
    if (analyser) {
      this._dataArray = new Uint8Array(analyser.frequencyBinCount);
    }
  }

  /**
   * Set current audio level (0-1) for idle pulsing.
   */
  setLevel(level) {
    this._targetLevel = Math.min(1, level * 5); // Amplify for visibility
  }

  /**
   * Start rendering.
   */
  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this._draw();
  }

  /**
   * Stop rendering.
   */
  stop() {
    this.isRunning = false;
    if (this._animationId) {
      cancelAnimationFrame(this._animationId);
      this._animationId = null;
    }
    this._drawIdle();
  }

  /**
   * Main render loop.
   */
  _draw() {
    if (!this.isRunning) return;
    this._animationId = requestAnimationFrame(() => this._draw());

    // Smooth level transitions
    this._level += (this._targetLevel - this._level) * 0.15;

    const { width, height } = this.canvas;
    const ctx = this.ctx;

    // Clear
    ctx.clearRect(0, 0, width, height);

    if (this.analyser && this._dataArray) {
      this.analyser.getByteTimeDomainData(this._dataArray);
      this._drawWaveform(this._dataArray, width, height);
    } else {
      this._drawIdleWave(width, height);
    }
  }

  /**
   * Draw waveform from analyser data.
   */
  _drawWaveform(data, width, height) {
    const ctx = this.ctx;
    const length = data.length;
    const midY = height / 2;

    // Create gradient
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, this.color + '80');
    gradient.addColorStop(0.5, this.color);
    gradient.addColorStop(1, this.color + '80');

    // Glow effect
    ctx.shadowColor = this.glowColor;
    ctx.shadowBlur = 8 + this._level * 12;

    // Draw main waveform
    ctx.beginPath();
    ctx.strokeStyle = gradient;
    ctx.lineWidth = this.lineWidth + this._level * 1.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const sliceWidth = width / length;
    let x = 0;

    for (let i = 0; i < length; i++) {
      const v = data[i] / 128.0; // Normalize to 0-2 range
      const y = midY + (v - 1) * midY * 0.85;

      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
      x += sliceWidth;
    }

    ctx.stroke();

    // Draw filled area beneath (subtle)
    ctx.beginPath();
    ctx.shadowBlur = 0;
    x = 0;
    for (let i = 0; i < length; i++) {
      const v = data[i] / 128.0;
      const y = midY + (v - 1) * midY * 0.85;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      x += sliceWidth;
    }
    ctx.lineTo(width, midY);
    ctx.lineTo(0, midY);
    ctx.closePath();

    const fillGradient = ctx.createLinearGradient(0, 0, 0, height);
    fillGradient.addColorStop(0, this.color + '15');
    fillGradient.addColorStop(1, 'transparent');
    ctx.fillStyle = fillGradient;
    ctx.fill();
  }

  /**
   * Draw idle wave animation when no analyser is active.
   */
  _drawIdleWave(width, height) {
    const ctx = this.ctx;
    const midY = height / 2;
    this._idlePhase += 0.02;

    ctx.shadowColor = this.glowColor;
    ctx.shadowBlur = 4;
    ctx.beginPath();
    ctx.strokeStyle = this.color + '40';
    ctx.lineWidth = 1.5;

    for (let x = 0; x < width; x++) {
      const normalizedX = x / width;
      const amplitude = 4 + this._level * 20;
      const y = midY + Math.sin(normalizedX * Math.PI * 4 + this._idlePhase) * amplitude
                     + Math.sin(normalizedX * Math.PI * 7 + this._idlePhase * 1.3) * amplitude * 0.3;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }

    ctx.stroke();

    // Center line
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.strokeStyle = this.color + '15';
    ctx.lineWidth = 1;
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();
  }

  /**
   * Draw a static idle state.
   */
  _drawIdle() {
    const { width, height } = this.canvas;
    const ctx = this.ctx;
    const midY = height / 2;

    ctx.clearRect(0, 0, width, height);
    ctx.beginPath();
    ctx.strokeStyle = this.color + '20';
    ctx.lineWidth = 1;
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();
  }

  _resizeCanvas() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.scale(dpr, dpr);
    this.canvas.style.width = rect.width + 'px';
    this.canvas.style.height = rect.height + 'px';
  }

  destroy() {
    this.stop();
    window.removeEventListener('resize', this._resizeCanvas);
  }
}
