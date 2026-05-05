const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const PipelineOrchestrator = require('../src/server/pipeline/PipelineOrchestrator');

describe('PipelineOrchestrator', () => {
  let pipeline;

  beforeEach(() => {
    pipeline = new PipelineOrchestrator();
    // Use fast latencies for testing
    pipeline.setLatencies({ stt: 20, llm: 30, tts: 20 });
  });

  afterEach(() => {
    pipeline.destroy();
  });

  describe('Full Pipeline', () => {
    it('processes audio through STT → LLM → TTS', async () => {
      const audioData = Buffer.alloc(1024);
      const events = [];

      const result = await pipeline.process(audioData, {
        onTranscript: (t) => events.push({ type: 'transcript', text: t.text }),
        onResponse: (r) => events.push({ type: 'response', text: r.text }),
      });

      assert.ok(result.requestId);
      assert.ok(result.stt);
      assert.ok(result.llm);
      assert.ok(result.tts);
      assert.ok(result.stt.text.length > 0);
      assert.ok(result.llm.text.length > 0);
      assert.ok(result.timing);
      assert.ok(result.timing.e2eLatency > 0);

      // Verify events were emitted
      assert.ok(events.some(e => e.type === 'transcript'));
      assert.ok(events.some(e => e.type === 'response'));
    });

    it('includes per-stage latency breakdown', async () => {
      const result = await pipeline.process(Buffer.alloc(1024));

      assert.ok(result.timing.stages.stt);
      assert.ok(result.timing.stages.llm);
      assert.ok(result.timing.stages.tts);

      assert.ok(result.timing.stages.stt.latency > 0);
      assert.ok(result.timing.stages.llm.latency > 0);
      assert.ok(result.timing.stages.tts.latency > 0);
    });
  });

  describe('Fallback on Circuit Breaker OPEN', () => {
    it('uses STT fallback when STT circuit is OPEN', async () => {
      pipeline.sttCircuit.forceState('OPEN');

      const result = await pipeline.process(Buffer.alloc(1024));

      assert.ok(result.degraded);
      assert.ok(result.fallbacks.includes('stt'));
      assert.ok(result.stt.isFallback);
    });

    it('uses LLM fallback when LLM circuit is OPEN', async () => {
      pipeline.llmCircuit.forceState('OPEN');

      const result = await pipeline.process(Buffer.alloc(1024));

      assert.ok(result.degraded);
      assert.ok(result.fallbacks.includes('llm'));
      assert.ok(result.llm.isFallback);
    });

    it('uses TTS fallback when TTS circuit is OPEN', async () => {
      pipeline.ttsCircuit.forceState('OPEN');

      const result = await pipeline.process(Buffer.alloc(1024));

      assert.ok(result.degraded);
      assert.ok(result.fallbacks.includes('tts'));
      assert.ok(result.tts.isFallback);
      assert.ok(result.tts.useClientTTS);
    });

    it('handles multiple circuits OPEN simultaneously', async () => {
      pipeline.sttCircuit.forceState('OPEN');
      pipeline.llmCircuit.forceState('OPEN');
      pipeline.ttsCircuit.forceState('OPEN');

      const result = await pipeline.process(Buffer.alloc(1024));

      assert.ok(result.degraded);
      assert.equal(result.fallbacks.length, 3);
    });
  });

  describe('Failure Rate Simulation', () => {
    it('handles STT failures and opens circuit after threshold', async () => {
      pipeline.setFailRates({ stt: 1.0, llm: 0, tts: 0 }); // 100% fail rate

      // Run enough requests to trip the circuit
      for (let i = 0; i < 6; i++) {
        await pipeline.process(Buffer.alloc(1024));
      }

      // Circuit should now be OPEN
      assert.equal(pipeline.sttCircuit.state, 'OPEN');
    });
  });

  describe('Latency Tracking', () => {
    it('records latency percentiles over multiple requests', async () => {
      for (let i = 0; i < 5; i++) {
        await pipeline.process(Buffer.alloc(1024));
      }

      const percentiles = pipeline.latencyTracker.getPercentiles();
      assert.ok(percentiles.e2e);
      assert.ok(percentiles.e2e.p50 > 0);
      assert.ok(percentiles.e2e.count === 5);
    });
  });

  describe('Pipeline Cancellation', () => {
    it('supports cancelling via cancelAll', () => {
      // Start a process but cancel immediately
      const promise = pipeline.process(Buffer.alloc(1024));
      pipeline.cancelAll();

      // Should complete (with error) without hanging
      return promise.then(result => {
        // May or may not have error depending on timing
        assert.ok(result);
      });
    });
  });

  describe('Pipeline Events', () => {
    it('emits pipeline:start event', async () => {
      const events = [];
      pipeline.on('pipeline:start', (d) => events.push('start'));
      pipeline.on('pipeline:complete', (d) => events.push('complete'));
      pipeline.on('pipeline:error', (d) => events.push('error'));

      await pipeline.process(Buffer.alloc(1024));

      assert.ok(events.includes('start'));
      // Pipeline either completes or errors, both are valid outcomes
      assert.ok(events.includes('complete') || events.includes('error'));
    });

    it('emits stage:start for each stage attempted', async () => {
      const stageStarts = [];
      pipeline.on('stage:start', (d) => stageStarts.push(d.stage));

      await pipeline.process(Buffer.alloc(1024));

      // STT always starts first
      assert.ok(stageStarts.includes('stt'));
    });
  });
});
