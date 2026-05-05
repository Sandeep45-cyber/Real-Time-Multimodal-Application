/**
 * AudioPlayback — Streaming audio playback via Web Audio API.
 *
 * Receives PCM audio chunks from the server and queues them for
 * seamless playback using AudioBufferSourceNode chaining.
 * Falls back to Web Speech Synthesis API when TTS circuit is open.
 */
class AudioPlayback {
  constructor() {
    this.audioContext = null;
    this.analyser = null;
    this.gainNode = null;
    this.isPlaying = false;
    this._queue = [];
    this._currentSource = null;
    this._nextStartTime = 0;
  }

  /**
   * Initialize playback context.
   */
  initialize() {
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)({
      sampleRate: 16000,
    });

    // Analyser for output waveform
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.85;

    // Gain control
    this.gainNode = this.audioContext.createGain();
    this.gainNode.gain.value = 0.8;
    this.gainNode.connect(this.analyser);
    this.analyser.connect(this.audioContext.destination);
  }

  /**
   * Queue an audio chunk for playback.
   * @param {ArrayBuffer} data - PCM Float32 audio data
   */
  playChunk(data) {
    if (!this.audioContext) this.initialize();

    try {
      const float32 = new Float32Array(data);
      const audioBuffer = this.audioContext.createBuffer(1, float32.length, 16000);
      audioBuffer.getChannelData(0).set(float32);

      const source = this.audioContext.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.gainNode);

      // Schedule seamless playback
      const now = this.audioContext.currentTime;
      const startTime = Math.max(now, this._nextStartTime);
      source.start(startTime);
      this._nextStartTime = startTime + audioBuffer.duration;

      this.isPlaying = true;
      source.onended = () => {
        if (this.audioContext.currentTime >= this._nextStartTime - 0.01) {
          this.isPlaying = false;
        }
      };
    } catch (e) {
      console.warn('AudioPlayback: chunk play error', e);
    }
  }

  /**
   * Fallback: use browser's Web Speech Synthesis API.
   * @param {string} text - Text to speak
   * @returns {Promise<void>}
   */
  speakWithBrowserTTS(text) {
    return new Promise((resolve, reject) => {
      if (!('speechSynthesis' in window)) {
        console.warn('Web Speech Synthesis not available');
        resolve();
        return;
      }

      // Cancel any ongoing speech
      speechSynthesis.cancel();

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.0;
      utterance.pitch = 1.0;
      utterance.volume = 0.8;

      // Try to use a natural-sounding voice
      const voices = speechSynthesis.getVoices();
      const preferred = voices.find(v =>
        v.name.includes('Google') || v.name.includes('Samantha') || v.name.includes('Daniel')
      );
      if (preferred) utterance.voice = preferred;

      utterance.onend = resolve;
      utterance.onerror = () => resolve(); // Don't reject on TTS errors

      this.isPlaying = true;
      speechSynthesis.speak(utterance);

      utterance.onend = () => {
        this.isPlaying = false;
        resolve();
      };
    });
  }

  /**
   * Stop all playback immediately (barge-in).
   */
  stop() {
    this.isPlaying = false;
    this._nextStartTime = 0;

    if ('speechSynthesis' in window) {
      speechSynthesis.cancel();
    }

    // Reset audio context timing
    if (this.audioContext && this.audioContext.state === 'running') {
      this.gainNode.gain.setValueAtTime(0, this.audioContext.currentTime);
      setTimeout(() => {
        if (this.gainNode) this.gainNode.gain.setValueAtTime(0.8, this.audioContext.currentTime);
      }, 50);
    }
  }

  /**
   * Get analyser for output waveform visualization.
   */
  getAnalyser() {
    if (!this.audioContext) this.initialize();
    return this.analyser;
  }

  destroy() {
    this.stop();
    if (this.audioContext) {
      this.audioContext.close();
      this.audioContext = null;
    }
  }
}
