const Logger = require('../utils/logger');

/**
 * Text-to-Speech Engine (Simulated)
 *
 * Simulates a streaming TTS service with:
 *   - Chunk-based audio generation
 *   - Configurable latency with jitter
 *   - AbortSignal support for barge-in cancellation
 *   - Fallback to text-only mode (client uses Web Speech API)
 *
 * In production, this would wrap ElevenLabs, Google Cloud TTS, or Amazon Polly.
 */
class TTSEngine {
  /**
   * @param {Object} options
   * @param {number} options.baseLatency - Base synthesis time in ms (default: 120)
   * @param {number} options.jitter - Max jitter in ms (default: 40)
   * @param {number} options.chunkSize - Bytes per audio chunk (default: 4096)
   * @param {number} options.failRate - Simulated failure probability (default: 0)
   */
  constructor(options = {}) {
    this.log = new Logger('tts-engine');
    this.baseLatency = options.baseLatency ?? 120;
    this.jitter = options.jitter ?? 40;
    this.chunkSize = options.chunkSize ?? 4096;
    this.failRate = options.failRate ?? 0;
  }

  /**
   * Synthesize speech from text, streaming audio chunks.
   *
   * @param {string} text - Text to synthesize
   * @param {Object} options
   * @param {AbortSignal} options.signal - Abort signal for cancellation
   * @param {Function} options.onChunk - Callback for each audio chunk
   * @returns {Promise<{ chunks: number, totalBytes: number, duration: number }>}
   */
  async synthesize(text, options = {}) {
    const { signal, onChunk } = options;
    const startTime = performance.now();

    if (signal?.aborted) throw new Error('TTS aborted before start');

    // Simulate failure
    if (Math.random() < this.failRate) {
      await this._delay(this.baseLatency * 0.3, signal);
      throw new Error('TTS service unavailable (simulated failure)');
    }

    // Calculate number of chunks based on text length
    // Roughly: 1 second of audio per 15 characters at normal speech rate
    const estimatedDurationSec = Math.max(0.5, text.length / 15);
    const numChunks = Math.max(1, Math.ceil(estimatedDurationSec * 2)); // ~2 chunks/sec
    const bytesPerChunk = this.chunkSize;

    // Initial synthesis latency (time-to-first-chunk)
    const initialDelay = this.baseLatency + this._jitter();
    await this._delay(initialDelay, signal);

    // Stream audio chunks
    let totalBytes = 0;
    for (let i = 0; i < numChunks; i++) {
      if (signal?.aborted) throw new Error('TTS aborted during synthesis');

      // Generate a simulated audio chunk (sine wave PCM data)
      const chunk = this._generateAudioChunk(bytesPerChunk, i, numChunks, text);
      totalBytes += chunk.byteLength;

      if (onChunk) {
        onChunk({
          data: chunk,
          index: i,
          total: numChunks,
          isLast: i === numChunks - 1,
        });
      }

      if (i < numChunks - 1) {
        // Inter-chunk delay (simulates streaming synthesis)
        const delay = 30 + Math.random() * 20;
        await this._delay(delay, signal);
      }
    }

    const duration = performance.now() - startTime;
    this.log.debug(`Synthesized ${numChunks} chunks (${totalBytes} bytes) in ${Math.round(duration)}ms`);

    return {
      chunks: numChunks,
      totalBytes,
      duration: Math.round(duration),
    };
  }

  /**
   * Generate a simulated audio chunk (simple sine wave PCM).
   * In production, this would be real audio from a TTS API.
   */
  _generateAudioChunk(size, chunkIndex, totalChunks, text) {
    const buffer = new ArrayBuffer(size);
    const view = new Float32Array(buffer);
    const sampleRate = 16000;

    // Generate a simple sine wave with varying frequency
    // Uses text hash to vary the output slightly per message
    const baseFreq = 200 + (this._simpleHash(text) % 200);

    for (let i = 0; i < view.length; i++) {
      const t = (chunkIndex * view.length + i) / sampleRate;
      const freq = baseFreq + Math.sin(t * 3) * 50;
      const amplitude = 0.3 * Math.max(0, 1 - (chunkIndex / totalChunks) * 0.3);

      // Composite waveform (fundamental + harmonics)
      view[i] = amplitude * (
        Math.sin(2 * Math.PI * freq * t) * 0.6 +
        Math.sin(2 * Math.PI * freq * 2 * t) * 0.25 +
        Math.sin(2 * Math.PI * freq * 3 * t) * 0.15
      );
    }

    return Buffer.from(buffer);
  }

  /**
   * Fallback: return text-only (client will use Web Speech Synthesis API).
   */
  static fallback(text) {
    return {
      text,
      chunks: 0,
      totalBytes: 0,
      duration: 0,
      isFallback: true,
      useClientTTS: true,
    };
  }

  _simpleHash(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash |= 0;
    }
    return Math.abs(hash);
  }

  _jitter() {
    return Math.floor(Math.random() * this.jitter * 2) - this.jitter;
  }

  _delay(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      if (signal) {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('TTS aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}

module.exports = TTSEngine;
