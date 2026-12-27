// AI without a key: which provider is used, and how its limit is respected.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let requests = [];
let handler;
const provider = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    handler(res);
  });
});

let config;
let llm;
let keepAwake;
before(async () => {
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${provider.address().port}`;
  Object.assign(process.env, { LLM_API_KEY: '', LLM_KEYLESS: 'true', LLM_KEYLESS_URL: url, KEEP_AWAKE: 'true', PUBLIC_URL: url, AI_COMMENTARY_GAP_MS: '' });
  ({ config } = await import('../../server/config.js'));
  llm = await import('../../server/ai/llm.js');
  keepAwake = await import('../../server/keepAwake.js');
});
after(() => provider.close());

const ask = () => llm.complete({ purpose: 'test', model: config.llm.smartModel, system: 's', user: 'u' });

describe('AI without a key', () => {
  it('is on, sends no authorization header, and shares one model', async () => {
    handler = (res) => res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    assert.equal(llm.llmEnabled(), true);
    assert.equal(await ask(), 'ok');
    assert.equal(requests[0].auth, undefined);
    assert.equal(config.llm.fastModel, config.llm.smartModel);
  });

  it('one commentary batch can hold every ball bowled between two requests', () => {
    assert.ok(config.llm.commentaryMaxWaiting >= config.llm.commentaryGapMs / config.sim.ballMs);
  });

  it('a 402 with retry-after is a rate limit: rest, do not count a failure', async () => {
    requests = [];
    handler = (res) => {
      res.statusCode = 402;
      res.setHeader('retry-after', '1');
      res.end('{}');
    };
    const failures = llm.aiStats.failures;
    assert.equal(await ask(), null);
    assert.equal(await ask(), null);
    assert.equal(requests.length, 1, 'the second call is not even sent');
    assert.equal(llm.aiStats.failures, failures);
  });
});

describe('work that can wait', () => {
  it('retries as soon as the rate limit ends', async () => {
    await new Promise((r) => setTimeout(r, 1050)); // the limit set by the test above
    requests = [];
    handler = (res) => {
      if (requests.length === 1) {
        res.statusCode = 402;
        res.setHeader('retry-after', '1');
        return res.end('{}');
      }
      return res.end(JSON.stringify({ choices: [{ message: { content: 'summary' } }] }));
    };
    assert.equal(await llm.completeWhenFree({ purpose: 'test', system: 's', user: 'u' }), 'summary');
    assert.equal(requests.length, 2);
  });

  it('gives up when the limit is longer than it may wait', async () => {
    handler = (res) => {
      res.statusCode = 429;
      res.setHeader('retry-after', '60');
      res.end('{}');
    };
    const started = Date.now();
    assert.equal(await llm.completeWhenFree({ purpose: 'test', system: 's', user: 'u' }, 1000), null);
    assert.ok(Date.now() - started < 500);
  });
});

describe('keep awake', () => {
  it('requests our own health check on a timer', async () => {
    requests = [];
    handler = (res) => res.end('{}');
    const timer = keepAwake.startKeepAwake({ everyMs: 20 });
    await new Promise((r) => setTimeout(r, 120));
    clearInterval(timer);
    assert.ok(requests.length >= 1);
    assert.equal(requests[0].url, '/api/health');
  });
});
