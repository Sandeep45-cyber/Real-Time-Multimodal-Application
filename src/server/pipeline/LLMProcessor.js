const Logger = require('../utils/logger');

/**
 * LLM Processor (Simulated)
 *
 * Simulates a streaming LLM service with:
 *   - Configurable TTFT (time-to-first-token)
 *   - Token-by-token streaming
 *   - Context-aware responses (greeting, question, general)
 *   - AbortSignal support for cancellation / barge-in
 *
 * In production, this would wrap OpenAI, Anthropic, or other LLM APIs.
 */
class LLMProcessor {
  /**
   * @param {Object} options
   * @param {number} options.ttft - Time to first token in ms (default: 250)
   * @param {number} options.tokenDelay - Inter-token delay in ms (default: 30)
   * @param {number} options.jitter - Max jitter in ms (default: 80)
   * @param {number} options.failRate - Simulated failure probability (default: 0)
   */
  constructor(options = {}) {
    this.log = new Logger('llm-processor');
    this.ttft = options.ttft ?? 250;
    this.tokenDelay = options.tokenDelay ?? 30;
    this.jitter = options.jitter ?? 80;
    this.failRate = options.failRate ?? 0;

    // Response templates mapped to input patterns
    this._responses = {
      greeting: [
        'Hello! I\'m your AI assistant. How can I help you today?',
        'Hi there! I\'m here and ready to help. What would you like to know?',
        'Hey! Great to hear from you. What can I assist you with?',
      ],
      weather: [
        'Based on current conditions, it looks like a partly cloudy day with temperatures around 72°F. There\'s a slight chance of rain later this evening, so you might want to grab an umbrella just in case.',
        'Today\'s forecast shows clear skies with a high of 68°F. Perfect weather for outdoor activities! UV index is moderate, so sunscreen is recommended.',
      ],
      joke: [
        'Why do programmers prefer dark mode? Because light attracts bugs! 🐛 Want to hear another one?',
        'What did the DNS server say to the other DNS server? "I don\'t know, let me look it up!" 😄',
      ],
      technical: [
        'That\'s a great question! In simple terms, machine learning is a subset of artificial intelligence where systems learn patterns from data rather than being explicitly programmed. The model is trained on examples and improves its performance over time. Think of it like teaching by showing rather than telling.',
        'Quantum computing leverages quantum mechanical phenomena like superposition and entanglement to process information in fundamentally different ways than classical computers. While a classical bit is either 0 or 1, a qubit can exist in a superposition of both states simultaneously.',
      ],
      general: [
        'That\'s an interesting topic! Let me share what I know. The key thing to understand is that this involves multiple interconnected concepts. Would you like me to break it down further or focus on a specific aspect?',
        'Great question! There are several important factors to consider here. Let me walk you through the main points and then we can dive deeper into any area that interests you.',
        'I\'d be happy to help with that! Here\'s what I can tell you — the answer depends on a few different variables, but the most important thing is to understand the underlying principles first.',
      ],
    };
  }

  /**
   * Generate a response for the given input text, streaming tokens.
   *
   * @param {string} inputText - Transcribed user input
   * @param {Object} options
   * @param {AbortSignal} options.signal - Abort signal for cancellation
   * @param {Function} options.onToken - Callback for each generated token
   * @returns {Promise<{ text: string, tokenCount: number, ttft: number, duration: number }>}
   */
  async generate(inputText, options = {}) {
    const { signal, onToken } = options;
    const startTime = performance.now();

    if (signal?.aborted) throw new Error('LLM aborted before start');

    // Simulate failure
    if (Math.random() < this.failRate) {
      await this._delay(this.ttft * 0.3, signal);
      throw new Error('LLM service unavailable (simulated failure)');
    }

    // Select response based on input
    const response = this._selectResponse(inputText);
    const tokens = this._tokenize(response);

    // Simulate time-to-first-token (the critical latency metric for LLMs)
    const actualTTFT = this.ttft + this._jitter();
    await this._delay(actualTTFT, signal);

    const ttftTimestamp = performance.now() - startTime;

    // Stream tokens
    let fullText = '';
    for (let i = 0; i < tokens.length; i++) {
      if (signal?.aborted) throw new Error('LLM aborted during generation');

      fullText += tokens[i];

      if (onToken) {
        onToken({
          token: tokens[i],
          text: fullText,
          index: i,
          total: tokens.length,
          isLast: i === tokens.length - 1,
        });
      }

      if (i < tokens.length - 1) {
        // Variable inter-token delay (simulates real LLM behavior)
        const delay = this.tokenDelay + Math.random() * 15 - 7;
        await this._delay(Math.max(5, delay), signal);
      }
    }

    const duration = performance.now() - startTime;
    this.log.debug(`Generated ${tokens.length} tokens in ${Math.round(duration)}ms (TTFT: ${Math.round(ttftTimestamp)}ms)`);

    return {
      text: fullText,
      tokenCount: tokens.length,
      ttft: Math.round(ttftTimestamp),
      duration: Math.round(duration),
    };
  }

  /**
   * Fallback response when circuit breaker is OPEN.
   */
  static fallback() {
    return {
      text: 'I\'m experiencing some difficulties right now. Please try again in a moment.',
      tokenCount: 0,
      ttft: 0,
      duration: 0,
      isFallback: true,
    };
  }

  /**
   * Select a response category based on input content.
   */
  _selectResponse(input) {
    const lower = input.toLowerCase();

    if (/^(hello|hi|hey|greetings)/i.test(lower)) {
      return this._random(this._responses.greeting);
    }
    if (/weather|temperature|forecast|rain/i.test(lower)) {
      return this._random(this._responses.weather);
    }
    if (/joke|funny|laugh|humor/i.test(lower)) {
      return this._random(this._responses.joke);
    }
    if (/machine learning|quantum|ai|artificial|programming|code|algorithm/i.test(lower)) {
      return this._random(this._responses.technical);
    }
    return this._random(this._responses.general);
  }

  /**
   * Simple tokenization (word-level with punctuation handling).
   */
  _tokenize(text) {
    // Split into word tokens, keeping spaces for natural display
    return text.match(/\S+\s*/g) || [text];
  }

  _random(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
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
          reject(new Error('LLM aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}

module.exports = LLMProcessor;
