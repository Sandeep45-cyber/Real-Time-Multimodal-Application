const { v4: uuidv4 } = require('uuid');
const { EventEmitter } = require('events');
const Logger = require('../utils/logger');
const CircuitBreaker = require('../resilience/CircuitBreaker');
const TimeoutHandler = require('../resilience/TimeoutHandler');
const RetryPolicy = require('../resilience/RetryPolicy');
const LatencyTracker = require('../monitoring/LatencyTracker');
const STTEngine = require('./STTEngine');
const LLMProcessor = require('./LLMProcessor');
const TTSEngine = require('./TTSEngine');
const config = require('../utils/config');

/**
 * Pipeline Orchestrator
 *
 * Manages the end-to-end streaming pipeline:
 *   Audio Input → STT → LLM → TTS → Audio Output
 *
 * Each stage is wrapped in:
 *   1. Circuit Breaker — fail-fast when downstream is unhealthy
 *   2. Timeout Handler — enforce per-stage latency budgets
 *   3. Retry Policy   — retry transient failures (limited)
 *
 * The orchestrator emits events at each stage for real-time monitoring.
 */
class PipelineOrchestrator extends EventEmitter {
  constructor() {
    super();
    this.log = new Logger('pipeline');

    // Initialize engines
    this.stt = new STTEngine({
      baseLatency: config.simulation.sttLatency,
      jitter: 50,
    });

    this.llm = new LLMProcessor({
      ttft: config.simulation.llmTTFT,
      tokenDelay: config.simulation.llmTokenDelay,
      jitter: 80,
    });

    this.tts = new TTSEngine({
      baseLatency: config.simulation.ttsLatency,
      jitter: 40,
    });

    // Initialize resilience components
    this.timeoutHandler = new TimeoutHandler();

    this.sttCircuit = new CircuitBreaker('stt', {
      ...config.circuitBreaker,
      fallback: () => STTEngine.fallback(),
    });

    this.llmCircuit = new CircuitBreaker('llm', {
      ...config.circuitBreaker,
      fallback: () => LLMProcessor.fallback(),
    });

    this.ttsCircuit = new CircuitBreaker('tts', {
      ...config.circuitBreaker,
      fallback: (text) => TTSEngine.fallback(text),
    });

    // Initialize retry policies (very conservative for real-time)
    this.sttRetry = new RetryPolicy({ maxRetries: 1, baseDelay: 50, maxDelay: 200 });
    this.llmRetry = new RetryPolicy({ maxRetries: 1, baseDelay: 100, maxDelay: 500 });
    this.ttsRetry = new RetryPolicy({ maxRetries: 1, baseDelay: 50, maxDelay: 200 });

    // Initialize latency tracker
    this.latencyTracker = new LatencyTracker(config.budget);

    // Track active requests for cancellation (barge-in)
    this._activeRequests = new Map();
  }

  /**
   * Process a voice request through the full pipeline.
   *
   * @param {Buffer} audioData - Raw audio from the client
   * @param {Object} callbacks - Event callbacks for streaming results
   * @returns {Promise<Object>} Complete pipeline result
   */
  async process(audioData, callbacks = {}) {
    const requestId = uuidv4();
    const controller = new AbortController();
    const { signal } = controller;

    this._activeRequests.set(requestId, { controller, startTime: Date.now() });
    this.latencyTracker.startRequest(requestId);

    this.emit('pipeline:start', { requestId });
    this.log.info(`Pipeline started: ${requestId.slice(0, 8)}`);

    let result = {
      requestId,
      stt: null,
      llm: null,
      tts: null,
      timing: null,
      degraded: false,
      fallbacks: [],
    };

    try {
      // ─── Stage 1: Speech-to-Text ───────────────────────────────
      this.emit('stage:start', { requestId, stage: 'stt' });
      this.latencyTracker.startStage(requestId, 'stt');

      const sttResult = await this.sttCircuit.execute(
        () => this.timeoutHandler.executeWithTimeout(
          'stt',
          (opts) => this.sttRetry.execute(
            () => this.stt.transcribe(audioData, {
              signal,
              onInterim: (interim) => {
                callbacks.onInterim?.(interim);
                this.emit('stt:interim', { requestId, ...interim });
              },
            })
          ),
          config.budget.stt
        )
      );

      const sttTiming = this.latencyTracker.endStage(requestId, 'stt');
      result.stt = sttResult;

      if (sttResult.isFallback) {
        result.degraded = true;
        result.fallbacks.push('stt');
      }

      this.emit('stage:complete', {
        requestId, stage: 'stt',
        result: { text: sttResult.text, confidence: sttResult.confidence },
        timing: sttTiming,
      });

      callbacks.onTranscript?.(sttResult);

      // Check abort before next stage
      if (signal.aborted) throw new Error('Pipeline aborted');

      // ─── Stage 2: LLM Processing ──────────────────────────────
      this.emit('stage:start', { requestId, stage: 'llm' });
      this.latencyTracker.startStage(requestId, 'llm');

      const llmResult = await this.llmCircuit.execute(
        () => this.timeoutHandler.executeWithTimeout(
          'llm',
          (opts) => this.llmRetry.execute(
            () => this.llm.generate(sttResult.text, {
              signal,
              onToken: (token) => {
                callbacks.onToken?.(token);
                this.emit('llm:token', { requestId, ...token });
              },
            })
          ),
          config.budget.llm
        )
      );

      const llmTiming = this.latencyTracker.endStage(requestId, 'llm');
      result.llm = llmResult;

      if (llmResult.isFallback) {
        result.degraded = true;
        result.fallbacks.push('llm');
      }

      this.emit('stage:complete', {
        requestId, stage: 'llm',
        result: { text: llmResult.text, tokenCount: llmResult.tokenCount, ttft: llmResult.ttft },
        timing: llmTiming,
      });

      callbacks.onResponse?.(llmResult);

      if (signal.aborted) throw new Error('Pipeline aborted');

      // ─── Stage 3: Text-to-Speech ──────────────────────────────
      this.emit('stage:start', { requestId, stage: 'tts' });
      this.latencyTracker.startStage(requestId, 'tts');

      const ttsResult = await this.ttsCircuit.execute(
        () => this.timeoutHandler.executeWithTimeout(
          'tts',
          (opts) => this.ttsRetry.execute(
            () => this.tts.synthesize(llmResult.text, {
              signal,
              onChunk: (chunk) => {
                callbacks.onAudioChunk?.(chunk);
                this.emit('tts:chunk', { requestId, index: chunk.index, total: chunk.total });
              },
            })
          ),
          config.budget.tts
        ),
        llmResult.text // Pass text for TTS fallback
      );

      const ttsTiming = this.latencyTracker.endStage(requestId, 'tts');
      result.tts = ttsResult;

      if (ttsResult.isFallback) {
        result.degraded = true;
        result.fallbacks.push('tts');
      }

      this.emit('stage:complete', {
        requestId, stage: 'tts',
        result: { chunks: ttsResult.chunks, totalBytes: ttsResult.totalBytes },
        timing: ttsTiming,
      });

      // ─── Pipeline Complete ─────────────────────────────────────
      result.timing = this.latencyTracker.completeRequest(requestId);
      this.emit('pipeline:complete', { requestId, result });

      this.log.info(`Pipeline complete: ${requestId.slice(0, 8)}`, {
        e2e: `${result.timing?.e2eLatency}ms`,
        degraded: result.degraded,
        fallbacks: result.fallbacks,
      });

      return result;

    } catch (error) {
      // Complete any in-progress tracking
      this.latencyTracker.completeRequest(requestId);

      this.emit('pipeline:error', { requestId, error: error.message, stage: error.stage });
      this.log.error(`Pipeline error: ${error.message}`, { requestId: requestId.slice(0, 8) });

      result.error = error.message;
      callbacks.onError?.(error);
      return result;

    } finally {
      this._activeRequests.delete(requestId);
    }
  }

  /**
   * Cancel an active request (barge-in: user started speaking while assistant is responding).
   */
  cancelRequest(requestId) {
    const active = this._activeRequests.get(requestId);
    if (active) {
      this.log.info(`Barge-in: cancelling request ${requestId.slice(0, 8)}`);
      active.controller.abort();
      this._activeRequests.delete(requestId);
      this.emit('pipeline:cancelled', { requestId });
    }
  }

  /**
   * Cancel all active requests.
   */
  cancelAll() {
    for (const [id, req] of this._activeRequests) {
      req.controller.abort();
    }
    this._activeRequests.clear();
  }

  /**
   * Get all circuit breaker instances (for health monitor registration).
   */
  getCircuitBreakers() {
    return {
      stt: this.sttCircuit,
      llm: this.llmCircuit,
      tts: this.ttsCircuit,
    };
  }

  /**
   * Inject failures for testing/demo purposes.
   */
  setFailRates({ stt = 0, llm = 0, tts = 0 } = {}) {
    this.stt.failRate = stt;
    this.llm.failRate = llm;
    this.tts.failRate = tts;
    this.log.info('Failure rates updated', { stt, llm, tts });
  }

  /**
   * Update simulated latencies.
   */
  setLatencies({ stt, llm, tts } = {}) {
    if (stt !== undefined) this.stt.baseLatency = stt;
    if (llm !== undefined) this.llm.ttft = llm;
    if (tts !== undefined) this.tts.baseLatency = tts;
    this.log.info('Latencies updated', { stt, llm, tts });
  }

  destroy() {
    this.cancelAll();
    this.sttCircuit.destroy();
    this.llmCircuit.destroy();
    this.ttsCircuit.destroy();
    this.removeAllListeners();
  }
}

module.exports = PipelineOrchestrator;
