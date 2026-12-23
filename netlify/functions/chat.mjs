// Serverless proxy: the browser never sees the model API key.
// Works with any OpenAI-compatible chat completions endpoint (Groq, Gemini, OpenAI, Mistral...).
// Configuration (Netlify environment variables):
//   LLM_API_KEY      required
//   LLM_BASE_URL     default https://api.groq.com/openai/v1
//   LLM_MODEL        default openai/gpt-oss-120b (Groq; llama-3.3-70b-versatile was retired from the free tier in Dec 2026)
//   DAILY_LIMIT      default 300 model calls per day for the whole site (0 = no limit)
//   ALLOWED_ORIGIN   optional; if set, requests from other origins are refused
import { TOOLS, SYSTEM_PROMPT } from "../../public/core.js";

const BASE_URL = (process.env.LLM_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, "");
const MODEL = process.env.LLM_MODEL || "openai/gpt-oss-120b";
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT ?? 300);
const MAX_MESSAGES = 40;
const MAX_CHARS = 60000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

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
  if (!process.env.LLM_API_KEY) return json({ error: "not_configured", detail: "LLM_API_KEY is not set on the server." }, 503);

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

  const payload = { model: MODEL, messages, tools: TOOLS, tool_choice: "auto", temperature: 0.1, max_tokens: 1600 };
  let upstream;
  try {
    upstream = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.LLM_API_KEY}` },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    return json({ error: "upstream_unreachable", detail: String(e.message || e) }, 502);
  }
  const text = await upstream.text();
  if (!upstream.ok) {
    const status = upstream.status === 429 ? 429 : 502;
    return json({ error: upstream.status === 429 ? "provider_quota" : "upstream_error", status: upstream.status, detail: text.slice(0, 500) }, status);
  }
  let data;
  try { data = JSON.parse(text); } catch { return json({ error: "upstream_bad_json" }, 502); }
  const message = data.choices?.[0]?.message;
  if (!message) return json({ error: "upstream_no_message", detail: text.slice(0, 500) }, 502);
  return json({ message, model: data.model || MODEL, usage: data.usage || null, calls_today: quota.used ?? null });
};

export const config = { path: "/api/chat" };
