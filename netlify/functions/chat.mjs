// Serverless proxy: the browser never sees the model API keys.
// Works with any OpenAI-compatible chat completions endpoint (Groq, Gemini, Cerebras, OpenAI, Mistral...).
// Configuration (Netlify environment variables):
//   LLM_API_KEY      required (provider 1)
//   LLM_BASE_URL     default https://api.groq.com/openai/v1
//   LLM_MODEL        default openai/gpt-oss-120b (Groq; llama-3.3-70b-versatile was retired from the free tier in Dec 2026)
//   LLM2_API_KEY, LLM2_BASE_URL, LLM2_MODEL   optional provider 2 (same for LLM3_*). Used when the one before it is
//                    rate-limited (429) or down (5xx), so the demo keeps answering when a free tier runs out.
//   LLM_ORDER        optional, e.g. "2,1,3": which provider to try first. Default "1,2,3".
//   DAILY_LIMIT      default 300 model calls per day for the whole site (0 = no limit)
//   ALLOWED_ORIGIN   optional; if set, requests from other origins are refused
import { TOOLS, SYSTEM_PROMPT } from "../../public/core.js";

const DAILY_LIMIT = Number(process.env.DAILY_LIMIT ?? 300);
const MAX_MESSAGES = 40;
const MAX_CHARS = 60000;

const json = (body, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extraHeaders } });

// The providers configured in the environment, in the order they should be tried.
export function providersFromEnv(env = process.env) {
  const slots = {
    1: { key: env.LLM_API_KEY, base: env.LLM_BASE_URL || "https://api.groq.com/openai/v1", model: env.LLM_MODEL || "openai/gpt-oss-120b" },
    2: { key: env.LLM2_API_KEY, base: env.LLM2_BASE_URL, model: env.LLM2_MODEL },
    3: { key: env.LLM3_API_KEY, base: env.LLM3_BASE_URL, model: env.LLM3_MODEL },
  };
  const order = String(env.LLM_ORDER || "1,2,3").split(",").map((s) => s.trim()).filter((s) => slots[s]);
  const seen = new Set();
  const out = [];
  for (const id of order) {
    if (seen.has(id)) continue;
    seen.add(id);
    const p = slots[id];
    if (!p.key || !p.base || !p.model) continue;
    out.push({ id: Number(id), key: p.key, base: p.base.replace(/\/$/, ""), model: p.model });
  }
  return out;
}

function payloadFor(provider, messages, { reasoning = true } = {}) {
  const payload = { model: provider.model, messages, tools: TOOLS, tool_choice: "auto", temperature: 0.1, max_tokens: 1600 };
  // gpt-oss models spend tokens on hidden reasoning; "low" keeps SQL quality and saves most of them (the free tiers are counted in tokens per minute).
  if (reasoning && /gpt-oss/i.test(provider.model)) payload.reasoning_effort = "low";
  return payload;
}

// Try the providers in order. A 429 or a 5xx moves on to the next one; any other answer is returned as is.
export async function callWithFailover(providers, messages, fetchFn = fetch) {
  let last = null;
  for (const provider of providers) {
    let reasoning = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      let upstream;
      try {
        upstream = await fetchFn(`${provider.base}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${provider.key}` },
          body: JSON.stringify(payloadFor(provider, messages, { reasoning })),
        });
      } catch (e) {
        last = { provider, status: 0, text: String(e.message || e) };
        break; // network problem: next provider
      }
      const text = await upstream.text();
      if (upstream.ok) return { ok: true, provider, text };
      last = { provider, status: upstream.status, text, retryAfter: upstream.headers?.get?.("retry-after") || null };
      // A provider that does not know reasoning_effort: retry the same provider once without it.
      if (upstream.status === 400 && reasoning && /reasoning_effort/i.test(text)) { reasoning = false; continue; }
      break;
    }
    if (last && (last.status === 429 || last.status >= 500 || last.status === 0)) continue; // next provider
    return { ok: false, ...last }; // 4xx that the next provider would repeat (bad request, tool call cut off...)
  }
  return { ok: false, ...(last || { status: 503, text: "no provider configured" }) };
}

async function countCall() {
  // Best effort: a per-day counter in Netlify Blobs. If Blobs is unavailable the call is allowed.
  if (!DAILY_LIMIT) return { ok: true };
  try {
    const { getStore } = await import("@netlify/blobs");
    const store = getStore({ name: "ask-your-store-usage", consistency: "strong" });
    const key = new Date().toISOString().slice(0, 10);
    const used = Number((await store.get(key)) || 0);
    if (used >= DAILY_LIMIT) return { ok: false, used };
    await store.set(key, String(used + 1));
    return { ok: true, used: used + 1 };
  } catch (e) {
    return { ok: true, note: "usage counter unavailable" };
  }
}

function validMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) return false;
  let chars = 0;
  for (const m of messages) {
    if (!m || typeof m.role !== "string") return false;
    if (!["system", "user", "assistant", "tool"].includes(m.role)) return false;
    chars += (typeof m.content === "string" ? m.content.length : 0) + JSON.stringify(m.tool_calls || "").length;
  }
  return chars <= MAX_CHARS;
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const providers = providersFromEnv();
  if (!providers.length) return json({ error: "not_configured", detail: "LLM_API_KEY is not set on the server." }, 503);

  const allowed = process.env.ALLOWED_ORIGIN;
  if (allowed) {
    const origin = req.headers.get("origin") || "";
    const referer = req.headers.get("referer") || "";
    if (!origin.startsWith(allowed) && !referer.startsWith(allowed)) return json({ error: "forbidden" }, 403);
  }

  let body;
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const messages = body.messages;
  if (!validMessages(messages)) return json({ error: "bad_request", detail: "messages missing or too long" }, 400);
  // The system prompt is always ours, whatever the client sent.
  messages[0] = { role: "system", content: SYSTEM_PROMPT };

  const quota = await countCall();
  if (!quota.ok) return json({ error: "quota", detail: `The demo reached its daily limit of ${DAILY_LIMIT} model calls. Try again tomorrow or use your own key.` }, 429);

  const result = await callWithFailover(providers, messages);
  if (!result.ok) {
    if (result.status === 429) {
      const retryAfter = Math.min(30, Math.max(5, Number(result.retryAfter) || 12));
      return json({ error: "provider_quota", status: 429, retry_after: retryAfter, detail: result.text.slice(0, 300) }, 429, { "retry-after": String(retryAfter) });
    }
    if (result.status === 0) return json({ error: "upstream_unreachable", detail: result.text.slice(0, 300) }, 502);
    return json({ error: "upstream_error", status: result.status, detail: result.text.slice(0, 500) }, 502);
  }
  let data;
  try { data = JSON.parse(result.text); } catch { return json({ error: "upstream_bad_json" }, 502); }
  const message = data.choices?.[0]?.message;
  if (!message) return json({ error: "upstream_no_message", detail: result.text.slice(0, 500) }, 502);
  return json({ message, model: data.model || result.provider.model, provider: result.provider.id, usage: data.usage || null, calls_today: quota.used ?? null });
};

export const config = { path: "/api/chat" };
