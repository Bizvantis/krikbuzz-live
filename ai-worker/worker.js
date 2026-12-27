// The AI provider for the live site: a Cloudflare Worker in front of Workers AI,
// speaking the same OpenAI chat format as every other provider we support.
//
// There is no shared API key to leak. Our server signs each request with a
// private key only it has (server/ai/signer.js), and this Worker checks the
// signature with the public key it reads from our server.
const SERVER_URL = 'https://krikbuzz-live-n8v1.onrender.com'; // whose requests to accept; env.SERVER_URL overrides
const MODELS = new Set(['@cf/meta/llama-3.1-8b-instruct-fp8-fast', '@cf/meta/llama-3.3-70b-instruct-fp8-fast']);
const MAX_BODY = 40_000;
const MAX_TOKENS = 1200;
const MAX_AGE_MS = 60_000;
const REFRESH_MS = 30_000;

const json = (status, body, headers = {}) => Response.json(body, { status, headers });
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

let cached = { key: null, at: 0 };
async function publicKey(env, refresh = false) {
  const age = Date.now() - cached.at;
  if (age < REFRESH_MS || (cached.key && !refresh)) return cached.key;
  cached.at = Date.now(); // also limits how often bad signatures can make us ask
  const res = await fetch(`${env.SERVER_URL ?? SERVER_URL}/api/ai/public-key`);
  if (res.ok) cached.key = await crypto.subtle.importKey('spki', bytes((await res.json()).publicKey), { name: 'Ed25519' }, false, ['verify']);
  return cached.key;
}

async function signedByOurServer(request, body, env) {
  const time = request.headers.get('x-krik-time') ?? '';
  const signature = request.headers.get('x-krik-signature') ?? '';
  if (!signature || !(Math.abs(Date.now() - Number(time)) < MAX_AGE_MS)) return false;
  const message = new TextEncoder().encode(`${time}.${body}`);
  const check = async (key) => {
    try {
      return Boolean(key) && (await crypto.subtle.verify('Ed25519', key, bytes(signature), message));
    } catch {
      return false; // not valid base64
    }
  };
  // A second look covers a server that was rebuilt with a new database, and so a new key.
  return (await check(await publicKey(env))) || check(await publicKey(env, true));
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/chat/completions') return json(404, { error: 'Not found' });
    const body = await request.text();
    if (body.length > MAX_BODY) return json(413, { error: 'Too large' });
    if (!(await signedByOurServer(request, body, env))) return json(401, { error: 'Bad signature' });

    const { model, messages, max_tokens, temperature = 0 } = JSON.parse(body);
    if (!MODELS.has(model)) return json(400, { error: 'Unknown model' });
    try {
      const out = await env.AI.run(model, { messages, temperature, max_tokens: Math.min(max_tokens ?? 200, MAX_TOKENS) });
      const text = out.response ?? out.choices?.[0]?.message?.content ?? '';
      return json(200, { choices: [{ message: { role: 'assistant', content: typeof text === 'string' ? text : JSON.stringify(text) } }] });
    } catch (err) {
      const message = String(err?.message ?? err).slice(0, 200);
      // The free allowance is per day: rest for a while instead of retrying each ball.
      if (/allocation|neurons|4006|3036/i.test(message)) return json(429, { error: message }, { 'retry-after': '600' });
      if (/capacity|too many|rate/i.test(message)) return json(429, { error: message }, { 'retry-after': '15' });
      return json(502, { error: message });
    }
  },
};
