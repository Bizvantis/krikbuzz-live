// Our server's signed client against the real Worker code, with a fake model behind it.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const FAST = '@cf/meta/llama-3.1-8b-instruct-fp8-fast';
const SMART = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
let llm;
let signer;
let worker;
let keepAwake;
let seen = [];
let run;
let env;
let first; // our server's key pair
const hits = [];

// One HTTP server plays both parts: the Worker, and our server's public key endpoint.
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    hits.push(req.url);
    if (req.method === 'GET') return res.end(JSON.stringify({ publicKey: signer.publicKey() }));
    const out = await worker.fetch(new Request(`http://worker${req.url}`, { method: 'POST', headers: req.headers, body }), env);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    return res.end(await out.text());
  });
});

before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { LLM_API_KEY: '', LLM_SIGNED: 'true', LLM_BASE_URL: url, LLM_FAST_MODEL: FAST, LLM_SMART_MODEL: SMART, LLM_REASONING_EFFORT: '', KEEP_AWAKE: 'true', PUBLIC_URL: url });
  llm = await import('../../server/ai/llm.js');
  signer = await import('../../server/ai/signer.js');
  keepAwake = await import('../../server/keepAwake.js');
  worker = (await import('../../ai-worker/worker.js')).default;
  first = signer.createKeys();
  signer.useKeys(first);
  env = { SERVER_URL: url, AI: { run: async (model, input) => (seen.push({ model, input }), run()) } };
});
after(() => server.close());
beforeEach(() => {
  seen = [];
  run = async () => ({ response: 'hello' });
});

const ask = (model = FAST) => llm.complete({ purpose: 'test', model, system: 's', user: 'u' });
const post = (body, headers) => worker.fetch(new Request('http://worker/chat/completions', { method: 'POST', headers, body }), env);
const BODY = JSON.stringify({ model: FAST, messages: [], max_tokens: 99_999 });

describe('AI Worker', () => {
  it('answers a request signed by our server', async () => {
    assert.equal(await ask(), 'hello');
    assert.equal(seen[0].model, FAST);
  });

  it('turns away unsigned, altered, stale and foreign requests before any model runs', async () => {
    signer.useKeys(signer.createKeys());
    const foreign = signer.signatureHeaders(BODY);
    signer.useKeys(first);
    const good = signer.signatureHeaders(BODY);
    const status = async (body, headers) => (await post(body, headers)).status;
    assert.equal(await status(BODY, {}), 401, 'unsigned');
    assert.equal(await status(BODY.replace('99999', '1'), good), 401, 'altered');
    assert.equal(await status(BODY, signer.signatureHeaders(BODY, Date.now() - 5 * 60_000)), 401, 'stale');
    assert.equal(await status(BODY, foreign), 401, 'signed by someone else');
    assert.equal(await status(BODY, { ...good, 'x-krik-signature': 'not base64!' }), 401, 'garbage');
    assert.equal(seen.length, 0);
  });

  it('caps the length of an answer and refuses other models', async () => {
    signer.useKeys(first);
    assert.equal((await post(BODY, signer.signatureHeaders(BODY))).status, 200);
    assert.equal(seen[0].input.max_tokens, 1200);
    const other = JSON.stringify({ model: 'expensive', messages: [] });
    assert.equal((await post(other, signer.signatureHeaders(other))).status, 400);
  });

  it('when the daily allowance is used up, the server rests and falls back', async () => {
    run = async () => {
      throw new Error('4006: you have used up your daily free allocation of 10,000 neurons');
    };
    assert.equal(await ask(SMART), null);
    assert.equal(await ask(SMART), null);
    assert.equal(seen.length, 1, 'the second call is not even sent');
    assert.equal(llm.paused(SMART), true);
    assert.equal(llm.paused(FAST), false);
  });
});

describe('work that can wait', () => {
  it('gives up at once when the rest is longer than it may wait', async () => {
    const started = Date.now();
    assert.equal(await llm.completeWhenFree({ purpose: 'test', model: SMART, system: 's', user: 'u' }, 1000), null);
    assert.ok(Date.now() - started < 500);
  });
});

describe('keep awake', () => {
  it('requests our own health check on a timer', async () => {
    hits.length = 0;
    const timer = keepAwake.startKeepAwake({ everyMs: 20 });
    await new Promise((r) => setTimeout(r, 120));
    clearInterval(timer);
    assert.equal(hits[0], '/api/health');
  });
});
