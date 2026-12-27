// The LLM client and the commentary batcher against a fake provider.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let requests = [];
let handler;
const provider = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const json = body ? JSON.parse(body) : null;
    requests.push({ url: req.url, body: json });
    handler(json, res, req);
  });
});
const reply = (res, content) => res.end(JSON.stringify({ choices: [{ message: { content } }] }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let llm;
let commentary;
before(async () => {
  await new Promise((r) => provider.listen(0, '127.0.0.1', r));
  // Set before the config is loaded; dotenv never overrides what is already set.
  process.env.LLM_BASE_URL = `http://127.0.0.1:${provider.address().port}`;
  process.env.LLM_API_KEY = 'test';
  process.env.LLM_FAST_MODEL = 'openai/gpt-oss-20b';
  process.env.LLM_SMART_MODEL = 'plain-model';
  process.env.LLM_REASONING_EFFORT = '';
  llm = await import('../../server/ai/llm.js');
  commentary = await import('../../server/ai/commentary.js');
});
after(() => provider.close());
beforeEach(() => (requests = []));

const ask = (model) => llm.complete({ purpose: 'test', model, system: 's', user: 'u', maxTokens: 60 });
const ball = (seq, batter = 'Arjun Rao') => ({
  seq, over: 0, ball: seq, bowler: 'Rohan Thakur', batter, runs: 4, extra: null, wicket: null, freeHit: false,
  score: { runs: 4 * seq, wickets: 0, overs: `0.${seq}` },
});
/** A provider that writes one line per delivery. */
const commentator = (text) => (json, res) => {
  const data = JSON.parse(json.messages[1].content.replace('DATA: ', ''));
  reply(res, JSON.stringify({ lines: data.map((d) => ({ id: d.id, text: text(d) })) }));
};

describe('llm client', () => {
  it('leaves a reasoning model room to think, and other models alone', async () => {
    handler = (_json, res) => reply(res, 'ok');
    await ask('openai/gpt-oss-20b');
    await ask('plain-model');
    assert.equal(requests[0].body.reasoning_effort, 'low');
    assert.ok(requests[0].body.max_tokens > 400);
    assert.equal(requests[1].body.reasoning_effort, undefined);
    assert.equal(requests[1].body.max_tokens, 60);
  });

  it('a rate limit rests that model only, for as long as the provider asked', async () => {
    handler = (json, res) => {
      if (json.model !== 'busy') return reply(res, 'ok');
      res.statusCode = 429;
      res.setHeader('retry-after', '1');
      res.end('{}');
    };
    assert.equal(await ask('busy'), null);
    assert.equal(await ask('busy'), null);
    assert.equal(requests.length, 1, 'the second call is not even sent');
    assert.equal(await ask('calm'), 'ok');
    await wait(1050);
    assert.equal(llm.paused('busy'), false);
  });

  it('stops calling a model after 5 failures in a row', async () => {
    handler = (_json, res) => {
      res.statusCode = 500;
      res.end('no');
    };
    for (let i = 0; i < 7; i++) await ask('broken');
    assert.equal(requests.length, 5);
    assert.deepEqual(llm.pausedModels(), ['broken']);
  });

  it('notices at boot that a configured model has been retired', async () => {
    handler = (_json, res) => res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-20b' }] }));
    await llm.checkModels();
    assert.deepEqual(llm.aiStats.missingModels, ['plain-model']);
  });
});

describe('commentary batches', () => {
  const run = async (balls, text, gapMs = 100) => {
    const lines = new Map();
    handler = commentator(text);
    const c = commentary.createCommentator({ viewerCount: () => 1, gapMs, onCommentary: async (b, line) => lines.set(b.seq, line) });
    for (const b of balls) {
      c.enqueue(b);
      await wait(15);
    }
    await wait(250);
    return lines;
  };

  it('every ball gets its own line, in fewer requests than balls', async () => {
    const lines = await run([1, 2, 3, 4, 5, 6].map((n) => ball(n)), (d) => `FOUR by Rao, they are ${d.scoreAfter} now!`);
    assert.equal(lines.size, 6);
    assert.match(lines.get(5), /20\/0/);
    assert.ok(requests.length <= 3, `${requests.length} requests`);
  });

  it('drops a line that belongs to another ball or invents a number', async () => {
    const balls = [ball(1), ball(2), ball(3, 'Vikram Iyer'), ball(4)];
    const lines = await run(balls, (d) => (d.id === 1 ? 'What a shot from Iyer, the crowd roars!' : d.id === 2 ? 'That went 102 metres, unbelievable!' : 'Four more, the crowd roars!'));
    const second = requests[1].body.messages[1].content;
    assert.match(second, /Iyer/);
    assert.equal(lines.has(2), false, 'names a batter from a different ball');
    assert.equal(lines.has(3), false, 'invented number');
    assert.ok(lines.has(4));
  });

  it('rejects teams and milestones that one delivery cannot show', () => {
    const facts = commentary.ballFacts(ball(1));
    assert.equal(commentary.validateLine('FOUR for Rao, India are cruising!', facts), null);
    assert.equal(commentary.validateLine('Thakur nearly had a maiden there!', facts), null);
    assert.ok(commentary.validateLine('FOUR! Rao finds the rope, what a hit!', facts));
  });

  it('spends nothing when nobody is watching', async () => {
    const c = commentary.createCommentator({ viewerCount: () => 0, gapMs: 0, onCommentary: async () => {} });
    c.enqueue(ball(1));
    await wait(30);
    assert.equal(requests.length, 0);
  });
});
