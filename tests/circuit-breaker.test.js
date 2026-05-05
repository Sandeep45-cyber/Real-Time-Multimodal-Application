const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const CircuitBreaker = require('../src/server/resilience/CircuitBreaker');

describe('CircuitBreaker', () => {
  let cb;

  beforeEach(() => {
    cb = new CircuitBreaker('test', {
      failureThreshold: 3,
      resetTimeout: 500,
      halfOpenMax: 1,
      windowSize: 10000,
    });
  });

  afterEach(() => {
    cb.destroy();
  });

  describe('Initial State', () => {
    it('starts in CLOSED state', () => {
      assert.equal(cb.state, 'CLOSED');
    });

    it('initializes metrics correctly', () => {
      const metrics = cb.metrics;
      assert.equal(metrics.totalRequests, 0);
      assert.equal(metrics.totalSuccesses, 0);
      assert.equal(metrics.totalFailures, 0);
    });
  });

  describe('CLOSED → OPEN transition', () => {
    it('remains CLOSED on success', async () => {
      await cb.execute(() => Promise.resolve('ok'));
      assert.equal(cb.state, 'CLOSED');
      assert.equal(cb.metrics.totalSuccesses, 1);
    });

    it('transitions to OPEN after reaching failure threshold', async () => {
      const failFn = () => Promise.reject(new Error('fail'));

      for (let i = 0; i < 3; i++) {
        await cb.execute(failFn).catch(() => {});
      }

      assert.equal(cb.state, 'OPEN');
      assert.equal(cb.metrics.totalFailures, 3);
    });

    it('does not trip OPEN before reaching threshold', async () => {
      const failFn = () => Promise.reject(new Error('fail'));

      for (let i = 0; i < 2; i++) {
        await cb.execute(failFn).catch(() => {});
      }

      assert.equal(cb.state, 'CLOSED');
    });

    it('emits stateChange event on transition', async () => {
      let emitted = null;
      cb.on('stateChange', (event) => { emitted = event; });

      const failFn = () => Promise.reject(new Error('fail'));
      for (let i = 0; i < 3; i++) {
        await cb.execute(failFn).catch(() => {});
      }

      assert.notEqual(emitted, null);
      assert.equal(emitted.from, 'CLOSED');
      assert.equal(emitted.to, 'OPEN');
    });
  });

  describe('OPEN state behavior', () => {
    it('rejects requests immediately when OPEN (fail-fast)', async () => {
      // Trip the circuit
      const failFn = () => Promise.reject(new Error('fail'));
      for (let i = 0; i < 3; i++) {
        await cb.execute(failFn).catch(() => {});
      }
      assert.equal(cb.state, 'OPEN');

      // Next request should be rejected
      await assert.rejects(
        () => cb.execute(() => Promise.resolve('should not run')),
        { name: 'CircuitOpenError' }
      );

      assert.equal(cb.metrics.totalRejections, 1);
    });

    it('uses fallback when OPEN and fallback is provided', async () => {
      const cbWithFallback = new CircuitBreaker('test-fb', {
        failureThreshold: 3,
        resetTimeout: 500,
        fallback: () => 'fallback-response',
      });

      const failFn = () => Promise.reject(new Error('fail'));
      for (let i = 0; i < 3; i++) {
        await cbWithFallback.execute(failFn).catch(() => {});
      }

      const result = await cbWithFallback.execute(() => Promise.resolve('ignored'));
      assert.equal(result, 'fallback-response');
      assert.equal(cbWithFallback.metrics.totalFallbacks, 1);

      cbWithFallback.destroy();
    });
  });

  describe('OPEN → HALF_OPEN → CLOSED recovery', () => {
    it('transitions to HALF_OPEN after reset timeout', async () => {
      const failFn = () => Promise.reject(new Error('fail'));
      for (let i = 0; i < 3; i++) {
        await cb.execute(failFn).catch(() => {});
      }
      assert.equal(cb.state, 'OPEN');

      // Wait for reset timeout
      await new Promise(r => setTimeout(r, 600));
      assert.equal(cb.state, 'HALF_OPEN');
    });

    it('transitions to CLOSED on successful probe in HALF_OPEN', async () => {
      const failFn = () => Promise.reject(new Error('fail'));
      for (let i = 0; i < 3; i++) {
        await cb.execute(failFn).catch(() => {});
      }

      await new Promise(r => setTimeout(r, 600));
      assert.equal(cb.state, 'HALF_OPEN');

      // Successful probe
      await cb.execute(() => Promise.resolve('recovered'));
      assert.equal(cb.state, 'CLOSED');
    });

    it('transitions back to OPEN on failed probe in HALF_OPEN', async () => {
      const failFn = () => Promise.reject(new Error('fail'));
      for (let i = 0; i < 3; i++) {
        await cb.execute(failFn).catch(() => {});
      }

      await new Promise(r => setTimeout(r, 600));
      assert.equal(cb.state, 'HALF_OPEN');

      // Failed probe
      await cb.execute(failFn).catch(() => {});
      assert.equal(cb.state, 'OPEN');
    });
  });

  describe('forceState', () => {
    it('allows forcing circuit to OPEN', () => {
      cb.forceState('OPEN');
      assert.equal(cb.state, 'OPEN');
    });

    it('allows forcing circuit to CLOSED', () => {
      cb.forceState('OPEN');
      cb.forceState('CLOSED');
      assert.equal(cb.state, 'CLOSED');
    });

    it('rejects invalid state', () => {
      assert.throws(
        () => cb.forceState('INVALID'),
        { message: /Invalid state/ }
      );
    });
  });

  describe('Sliding Window', () => {
    it('only counts failures within the window', async () => {
      const shortWindowCb = new CircuitBreaker('window-test', {
        failureThreshold: 3,
        windowSize: 200,
      });

      const failFn = () => Promise.reject(new Error('fail'));

      // Two failures
      await shortWindowCb.execute(failFn).catch(() => {});
      await shortWindowCb.execute(failFn).catch(() => {});

      // Wait for window to expire
      await new Promise(r => setTimeout(r, 300));

      // One more failure — should not trip because previous ones expired
      await shortWindowCb.execute(failFn).catch(() => {});
      assert.equal(shortWindowCb.state, 'CLOSED');

      shortWindowCb.destroy();
    });
  });
});
