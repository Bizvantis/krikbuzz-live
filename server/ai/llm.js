// One small client for any OpenAI-compatible chat API (Groq, OpenRouter,
// Gemini's OpenAI endpoint, local Ollama...). Every call has a hard timeout,
// and every MODEL has its own circuit breaker: when one is rate limited or
// failing we stop calling it for a while, its features drop to their
// deterministic fallbacks at once, and the other model carries on.
import { config } from '../config.js';
import { log } from '../log.js';

export const aiStats = { calls: 0, failures: 0, timeouts: 0, rateLimited: 0, latencies: [], byPurpose: {}, missingModels: [] };

const MAX_FAILURES = 5;
const PAUSE_MS = 30_000;
const breakers = new Map(); // model -> { failures, pausedUntil }

function breaker(model) {
  if (!breakers.has(model)) breakers.set(model, { failures: 0, pausedUntil: 0 });
  return breakers.get(model);
}

export const llmEnabled = () => Boolean(config.llm.apiKey) || config.llm.keyless;
const authHeader = () => (config.llm.apiKey ? { authorization: `Bearer ${config.llm.apiKey}` } : {});
export const paused = (model) => Date.now() < breaker(model).pausedUntil;
export const pausedModels = () => [...breakers.keys()].filter(paused);

function recordLatency(ms) {
  aiStats.latencies.push(ms);
  if (aiStats.latencies.length > 200) aiStats.latencies.shift();
}

export function latencyP50() {
  const s = [...aiStats.latencies].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
}

/** How long a 429 tells us to stay away: its retry-after header, within reason. */
function retryAfterMs(res) {
  const seconds = Number(res.headers.get('retry-after'));
  return seconds > 0 ? Math.min(seconds * 1000, 10 * 60_000) : PAUSE_MS;
}

/**
 * Reasoning models (gpt-oss) think before they answer, and that thinking comes
 * out of max_tokens: ask for little of it, and leave room for it.
 */
function reasoningOptions(model, maxTokens) {
  const effort = config.llm.reasoningEffort || (/gpt-oss/.test(model) ? 'low' : '');
  return effort ? { reasoning_effort: effort, max_tokens: maxTokens + 400 } : { max_tokens: maxTokens };
}

/**
 * @returns {Promise<string|null>} the model text, or null on any failure.
 * Callers must treat null as "use your fallback", never as an error to show.
 */
export async function complete({ purpose, model = config.llm.fastModel, system, user, maxTokens = 200, json = false, timeoutMs = config.llm.timeoutMs }) {
  if (!llmEnabled() || paused(model)) return null;
  const state = breaker(model);
  aiStats.calls += 1;
  aiStats.byPurpose[purpose] = (aiStats.byPurpose[purpose] ?? 0) + 1;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', ...authHeader() },
      body: JSON.stringify({
        model,
        temperature: 0,
        ...reasoningOptions(model, maxTokens),
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    // The keyless API reports its limit as a 402 that also carries retry-after.
    if (res.status === 429 || (res.status === 402 && res.headers.has('retry-after'))) {
      // Not a fault: the provider said when to come back, so do exactly that.
      aiStats.rateLimited += 1;
      const wait = retryAfterMs(res);
      state.pausedUntil = Date.now() + wait;
      log.warn('llm rate limited', { purpose, model, waitMs: wait });
      return null;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('empty completion');
    state.failures = 0;
    recordLatency(Date.now() - started);
    return text;
  } catch (err) {
    aiStats.failures += 1;
    if (err.name === 'AbortError') aiStats.timeouts += 1;
    state.failures += 1;
    if (state.failures >= MAX_FAILURES) {
      state.pausedUntil = Date.now() + PAUSE_MS;
      state.failures = 0;
      log.warn('llm circuit opened', { model, forMs: PAUSE_MS });
    }
    log.warn('llm call failed', { purpose, model, err: err.message });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * For work nobody is waiting on: if the model is resting, try again the moment
 * its rest ends, for at most `maxWaitMs`, before giving up.
 */
export async function completeWhenFree(options, maxWaitMs = 90_000) {
  const model = options.model ?? config.llm.fastModel;
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const text = await complete(options);
    const { pausedUntil } = breaker(model);
    if (text || !llmEnabled() || !paused(model) || pausedUntil > deadline) return text;
    await new Promise((resolve) => setTimeout(resolve, pausedUntil - Date.now() + 5));
  }
}

/**
 * Boot check: does the provider still serve the models we are configured for?
 * Providers retire models, and with fallbacks everywhere that failure is
 * silent. This makes it loud, in the log and in /api/stats.
 */
export async function checkModels() {
  if (!llmEnabled() || config.llm.keyless) return; // the keyless API has one model and its own list format
  try {
    const res = await fetch(`${config.llm.baseUrl}/models`, {
      headers: authHeader(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ids = ((await res.json()).data ?? []).map((m) => String(m.id).replace(/^models\//, ''));
    const wanted = [...new Set([config.llm.fastModel, config.llm.smartModel])];
    aiStats.missingModels = wanted.filter((m) => !ids.includes(m));
    if (aiStats.missingModels.length) log.error('LLM model not available: set LLM_FAST_MODEL / LLM_SMART_MODEL', { missing: aiStats.missingModels });
    else log.info('LLM models available', { models: wanted });
  } catch (err) {
    log.error('LLM check failed: is LLM_API_KEY right?', { err: err.message });
  }
}

/** Parse a JSON object out of a model reply, tolerating code fences. */
export function parseJson(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
