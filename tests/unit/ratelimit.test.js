import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../../server/services/rateLimiter.js';

describe('sliding window rate limiter (memory)', () => {
  it('allows 5 per window, blocks the 6th, and tells you when to retry', async () => {
    const rl = createRateLimiter({ redis: null, limit: 5, windowMs: 200 });
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await rl.hit('u1'));
    assert.deepEqual(results.map((r) => r.allowed), [true, true, true, true, true, false]);
    assert.ok(results[5].retryAfterMs > 0 && results[5].retryAfterMs <= 200);
  });

  it('keys are independent', async () => {
    const rl = createRateLimiter({ redis: null, limit: 1, windowMs: 1000 });
    assert.ok((await rl.hit('a')).allowed);
    assert.ok((await rl.hit('b')).allowed);
    assert.equal((await rl.hit('a')).allowed, false);
  });

  it('frees up as the window slides', async () => {
    const rl = createRateLimiter({ redis: null, limit: 2, windowMs: 100 });
    await rl.hit('x');
    await rl.hit('x');
    assert.equal((await rl.hit('x')).allowed, false);
    await new Promise((r) => setTimeout(r, 120));
    assert.ok((await rl.hit('x')).allowed);
  });
});
