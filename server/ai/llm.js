// One small client for any OpenAI-compatible chat API (Groq, OpenRouter,
// Gemini's OpenAI endpoint, local Ollama...). Every call has a hard timeout and
// goes through a circuit breaker: after repeated failures we stop calling for
// a cool-down and every feature drops to its deterministic fallback at once.
import { config } from '../config.js';
import { log } from '../log.js';

export const aiStats = {
  calls: 0,
  failures: 0,
  timeouts: 0,
  rateLimited: 0,
  circuitOpenUntil: 0,
  latencies: [],
  byPurpose: {},
};

let consecutiveFailures = 0;

export const llmEnabled = () => Boolean(config.llm.apiKey);
export const circuitOpen = () => Date.now() < aiStats.circuitOpenUntil;

function recordLatency(ms) {
  aiStats.latencies.push(ms);
  if (aiStats.latencies.length > 200) aiStats.latencies.shift();
}

export function latencyP50() {
  const s = [...aiStats.latencies].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
}

/**
 * @returns {Promise<string|null>} the model text, or null on any failure.
 * Callers must treat null as "use your fallback", never as an error to show.
 */
export async function complete({ purpose, model, system, user, maxTokens = 200, json = false, timeoutMs = config.llm.timeoutMs }) {
  if (!llmEnabled() || circuitOpen()) return null;
  aiStats.calls += 1;
  aiStats.byPurpose[purpose] = (aiStats.byPurpose[purpose] ?? 0) + 1;
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.llm.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llm.apiKey}` },
      body: JSON.stringify({
        model: model ?? config.llm.fastModel,
        temperature: 0,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (res.status === 429) {
      aiStats.rateLimited += 1;
      throw new Error('rate limited');
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('empty completion');
    consecutiveFailures = 0;
    recordLatency(Date.now() - started);
    return text;
  } catch (err) {
    aiStats.failures += 1;
    if (err.name === 'AbortError') aiStats.timeouts += 1;
    consecutiveFailures += 1;
    if (consecutiveFailures >= 5) {
      aiStats.circuitOpenUntil = Date.now() + 30_000;
      consecutiveFailures = 0;
      log.warn('llm circuit opened for 30s');
    }
    log.warn('llm call failed', { purpose, err: err.message });
    return null;
  } finally {
    clearTimeout(timer);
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
