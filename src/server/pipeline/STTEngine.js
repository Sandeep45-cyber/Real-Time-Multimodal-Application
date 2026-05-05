const Logger = require('../utils/logger');

/**
 * Speech-to-Text Engine (Simulated)
 *
 * Simulates a streaming STT service with:
 *   - Configurable latency with random jitter (mimics real-world variance)
 *   - Interim (partial) transcription results
 *   - Final transcription result
 *   - AbortSignal support for timeout cancellation
 *
 * In production, this would wrap Deepgram, Google Cloud STT, or Whisper API.
 */
class STTEngine {
  /**
   * @param {Object} options
   * @param {number} options.baseLatency - Base processing time in ms (default: 150)
   * @param {number} options.jitter - Max random jitter in ms (default: 50)
   * @param {number} options.failRate - Probability of simulated failure 0-1 (default: 0)
   */
  constructor(options = {}) {
    this.log = new Logger('stt-engine');
    this.baseLatency = options.baseLatency ?? 150;
    this.jitter = options.jitter ?? 50;
    this.failRate = options.failRate ?? 0;

    // Simulated vocabulary for generating transcripts
    this._phrases = [
      'What is the weather like today?',
      'Tell me a joke please.',
      'How does machine learning work?',
      'Set a timer for five minutes.',
      'What time is it right now?',
      'Can you explain quantum computing?',
      'Play some relaxing music.',
      'What are the latest technology news?',
      'Help me write an email.',
      'Translate hello to Spanish.',
      'What is the meaning of life?',
      'How do I make pasta carbonara?',
      'Tell me about the solar system.',
      'What is artificial intelligence?',
      'Read me today\'s headlines.',
    ];
  }

  /**
   * Process audio data and return a transcription.
   *
   * @param {Buffer|ArrayBuffer} audioData - Raw audio data
   * @param {Object} options
   * @param {AbortSignal} options.signal - Abort signal for cancellation
   * @param {Function} options.onInterim - Callback for interim results
   * @returns {Promise<{ text: string, confidence: number, duration: number }>}
   */
  async transcribe(audioData, options = {}) {
    const { signal, onInterim } = options;
    const startTime = performance.now();

    // Check abort before starting
    if (signal?.aborted) {
      throw new Error('STT aborted before start');
    }

    // Simulate failure
    if (Math.random() < this.failRate) {
      const delay = this.baseLatency * 0.5;
      await this._delay(delay, signal);
      throw new Error('STT service unavailable (simulated failure)');
    }

    // Select a random transcript
    const fullText = this._phrases[Math.floor(Math.random() * this._phrases.length)];
    const words = fullText.split(' ');

    // Emit interim results (partial transcription, simulating streaming STT)
    const interimDelay = Math.max(20, this.baseLatency / words.length);
    let partial = '';

    for (let i = 0; i < words.length; i++) {
      if (signal?.aborted) throw new Error('STT aborted during processing');

      partial += (i > 0 ? ' ' : '') + words[i];

      if (onInterim && i < words.length - 1) {
        await this._delay(interimDelay, signal);
        onInterim({
          text: partial,
          isFinal: false,
          progress: (i + 1) / words.length,
        });
      }
    }

    // Final processing delay with jitter
    const remainingDelay = Math.max(0,
      this.baseLatency - interimDelay * words.length + this._jitter()
    );
    if (remainingDelay > 0) {
      await this._delay(remainingDelay, signal);
    }

    const duration = performance.now() - startTime;
    this.log.debug(`Transcription complete: "${fullText}" (${Math.round(duration)}ms)`);

    return {
      text: fullText,
      confidence: 0.85 + Math.random() * 0.14, // 0.85 - 0.99
      duration: Math.round(duration),
    };
  }

  /**
   * Fallback transcription for when circuit breaker is OPEN.
   */
  static fallback() {
    return {
      text: '[Transcription unavailable — service degraded]',
      confidence: 0,
      duration: 0,
      isFallback: true,
    };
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
          reject(new Error('STT aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}

module.exports = STTEngine;
