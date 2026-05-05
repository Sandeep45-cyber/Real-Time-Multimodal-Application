const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const TimeoutHandler = require('../src/server/resilience/TimeoutHandler');

describe('TimeoutHandler', () => {
  let handler;

  beforeEach(() => {
    handler = new TimeoutHandler();
  });

  describe('Successful execution within timeout', () => {
    it('returns the result when function completes in time', async () => {
      const result = await handler.executeWithTimeout(
        'test-stage',
        async () => {
          await new Promise(r => setTimeout(r, 10));
          return 'success';
        },
        1000
      );
      assert.equal(result, 'success');
    });

    it('records successful metrics', async () => {
      await handler.executeWithTimeout('stage-a', () => Promise.resolve('ok'), 1000);
      const metrics = handler.getMetrics();
      assert.equal(metrics['stage-a'].total, 1);
      assert.equal(metrics['stage-a'].timeouts, 0);
      assert.equal(metrics['stage-a'].timeoutRate, '0.0%');
    });
  });

  describe('Timeout triggering', () => {
    it('throws TimeoutError when function exceeds timeout', async () => {
      await assert.rejects(
        () => handler.executeWithTimeout(
          'slow-stage',
          () => new Promise(r => setTimeout(r, 500)),
          50
        ),
        (error) => {
          assert.equal(error.name, 'TimeoutError');
          assert.equal(error.stage, 'slow-stage');
          assert.equal(error.timeoutMs, 50);
          assert.equal(error.isTimeout, true);
          return true;
        }
      );
    });

    it('records timeout in metrics', async () => {
      await handler.executeWithTimeout(
        'timeout-stage',
        () => new Promise(r => setTimeout(r, 500)),
        50
      ).catch(() => {});

      const metrics = handler.getMetrics();
      assert.equal(metrics['timeout-stage'].timeouts, 1);
      assert.equal(metrics['timeout-stage'].total, 1);
    });

    it('provides abort signal to the function', async () => {
      let receivedSignal = null;

      await handler.executeWithTimeout(
        'signal-test',
        async (opts) => {
          receivedSignal = opts.signal;
          await new Promise(r => setTimeout(r, 500));
        },
        50
      ).catch(() => {});

      assert.notEqual(receivedSignal, null);
      assert.equal(receivedSignal.aborted, true);
    });
  });

  describe('AbortController cancellation', () => {
    it('aborts in-flight work when timeout fires', async () => {
      let wasAborted = false;

      await handler.executeWithTimeout(
        'abort-test',
        async (opts) => {
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => resolve('too late'), 500);
            opts.signal.addEventListener('abort', () => {
              clearTimeout(timer);
              wasAborted = true;
              reject(new Error('Aborted'));
            });
          });
        },
        50
      ).catch(() => {});

      assert.equal(wasAborted, true);
    });
  });

  describe('Multiple stages', () => {
    it('tracks metrics independently per stage', async () => {
      await handler.executeWithTimeout('a', () => Promise.resolve(), 1000);
      await handler.executeWithTimeout('b', () => Promise.resolve(), 1000);
      await handler.executeWithTimeout('a', () => Promise.resolve(), 1000);

      const metrics = handler.getMetrics();
      assert.equal(metrics['a'].total, 2);
      assert.equal(metrics['b'].total, 1);
    });
  });

  describe('Reset', () => {
    it('clears all metrics', async () => {
      await handler.executeWithTimeout('x', () => Promise.resolve(), 1000);
      handler.reset();
      const metrics = handler.getMetrics();
      assert.deepEqual(metrics, {});
    });
  });
});
