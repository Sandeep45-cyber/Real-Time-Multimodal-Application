/**
 * AudioCapture — Web Audio API microphone capture with VAD.
 *
 * Captures microphone audio using MediaStream + AudioContext,
 * performs simple energy-based Voice Activity Detection,
 * and streams PCM chunks to the pipeline.
 */
class AudioCapture {
  constructor() {
    this.audioContext = null;
    this.stream = null;
    this.source = null;
    this.analyser = null;
    this.processor = null;
    this.isCapturing = false;
    this.isAvailable = false;

    // VAD settings
    this.vadThreshold = 0.015;
    this.vadSilenceTimeout = 1200; // ms of silence before stopping
    this._vadTimer = null;
    this._isSpeaking = false;

    // Callbacks
    this.onAudioData = null;
    this.onVADStateChange = null;
    this.onLevelChange = null;
  }

  /**
   * Initialize audio capture (request mic permission).
   */
  async initialize() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          sampleRate: 16000,
        },
      });

      this.audioContext = new (window.AudioContext || window.webkitAudioContext)({
        sampleRate: 16000,
      });

      this.source = this.audioContext.createMediaStreamSource(this.stream);

      // AnalyserNode for waveform visualization + VAD
      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.8;
      this.source.connect(this.analyser);

      this.isAvailable = true;
      return true;
    } catch (error) {
      console.warn('Microphone not available:', error.message);
      this.isAvailable = false;
      return false;
    }
  }

  /**
   * Start capturing audio.
   */
  start() {
    if (!this.isAvailable || this.isCapturing) return;
    this.isCapturing = true;
    this._isSpeaking = false;

    // Use ScriptProcessor for capturing PCM data
    // (AudioWorklet is preferred in production but requires separate file serving)
    const bufferSize = 4096;
    this.processor = this.audioContext.createScriptProcessor(bufferSize, 1, 1);

    this.processor.onaudioprocess = (event) => {
      if (!this.isCapturing) return;

      const inputData = event.inputBuffer.getChannelData(0);
      const energy = this._computeEnergy(inputData);

      // Report audio level for visualization
      this.onLevelChange?.(energy);

      // Voice Activity Detection
      if (energy > this.vadThreshold) {
        if (!this._isSpeaking) {
          this._isSpeaking = true;
          this.onVADStateChange?.('speaking');
        }
        // Reset silence timer
        if (this._vadTimer) {
          clearTimeout(this._vadTimer);
          this._vadTimer = null;
        }
      } else if (this._isSpeaking) {
        // Start silence countdown
        if (!this._vadTimer) {
          this._vadTimer = setTimeout(() => {
            this._isSpeaking = false;
            this.onVADStateChange?.('silent');
            this._vadTimer = null;
          }, this.vadSilenceTimeout);
        }
      }

      // Send audio data
      if (this._isSpeaking || energy > this.vadThreshold * 0.5) {
        const pcm = new Float32Array(inputData);
        this.onAudioData?.(pcm);
      }
    };

    this.source.connect(this.processor);
    this.processor.connect(this.audioContext.destination);

    // Resume audio context if suspended
    if (this.audioContext.state === 'suspended') {
      this.audioContext.resume();
    }
  }

  /**
   * Stop capturing audio.
   */
  stop() {
    this.isCapturing = false;
    this._isSpeaking = false;

    if (this._vadTimer) {
      clearTimeout(this._vadTimer);
      this._vadTimer = null;
    }

    if (this.processor) {
      this.processor.disconnect();
      this.processor = null;
    }
  }

  /**
   * Get the analyser node for waveform visualization.
   */
  getAnalyser() {
    return this.analyser;
  }

  /**
   * Compute RMS energy of an audio buffer.
   */
  _computeEnergy(buffer) {
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) {
      sum += buffer[i] * buffer[i];
    }
    return Math.sqrt(sum / buffer.length);
  }

  /**
   * Convert Float32 PCM to Int16 PCM for transmission.
   */
  static float32ToInt16(float32Array) {
    const int16 = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }
    return int16;
  }

  /**
   * Clean up resources.
   */
  destroy() {
    this.stop();
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.audioContext) {
      this.audioContext.close();
      this.audioContext = null;
    }
  }
}
