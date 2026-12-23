import { test } from "node:test";
import assert from "node:assert/strict";
import { providersFromEnv, callWithFailover } from "../netlify/functions/chat.mjs";

const env = {
  LLM_API_KEY: "k1", // Groq defaults
  LLM2_API_KEY: "k2", LLM2_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai/", LLM2_MODEL: "gemini-2.5-flash",
  LLM3_BASE_URL: "https://api.cerebras.ai/v1", LLM3_MODEL: "gpt-oss-120b", // no key: skipped
};

const fakeFetch = (script) => {
  const calls = [];
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, model: body.model, reasoning: body.reasoning_effort, auth: init.headers.authorization });
    const step = script.shift() || { status: 200, body: { choices: [{ message: { content: "ok" } }] } };
    return { ok: step.status === 200, status: step.status, headers: { get: (h) => (h === "retry-after" ? step.retryAfter || null : null) }, text: async () => JSON.stringify(step.body) };
  };
  fn.calls = calls;
  return fn;
};

test("providers come from the environment, in LLM_ORDER, skipping incomplete ones", () => {
  const ps = providersFromEnv(env);
  assert.deepEqual(ps.map((p) => [p.id, p.model, p.base]), [
    [1, "openai/gpt-oss-120b", "https://api.groq.com/openai/v1"],
    [2, "gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta/openai"],
  ]);
  assert.deepEqual(providersFromEnv({ ...env, LLM_ORDER: "2,1,2,9" }).map((p) => p.id), [2, 1]);
  assert.deepEqual(providersFromEnv({}), []);
});

test("a 429 from the first provider fails over to the second; a 4xx does not", async () => {
  const ps = providersFromEnv(env);
  const f = fakeFetch([{ status: 429, retryAfter: "7" }, { status: 200, body: { choices: [{ message: { content: "from gemini" } }] } }]);
  const r = await callWithFailover(ps, [{ role: "user", content: "hi" }], f);
  assert.equal(r.ok, true);
  assert.equal(r.provider.id, 2);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].reasoning, "low", "gpt-oss gets reasoning_effort low");
  assert.equal(f.calls[1].reasoning, undefined, "other models do not");
  assert.equal(f.calls[1].auth, "Bearer k2");

  const g = fakeFetch([{ status: 400, body: { error: { code: "tool_use_failed" } } }]);
  const r2 = await callWithFailover(ps, [{ role: "user", content: "hi" }], g);
  assert.equal(r2.ok, false);
  assert.equal(r2.status, 400);
  assert.equal(g.calls.length, 1, "a bad request is not retried on another provider");
});

test("when every provider is rate-limited the last 429 and its retry-after come back", async () => {
  const ps = providersFromEnv(env);
  const f = fakeFetch([{ status: 429, retryAfter: "20" }, { status: 429, retryAfter: "9" }]);
  const r = await callWithFailover(ps, [{ role: "user", content: "hi" }], f);
  assert.equal(r.ok, false);
  assert.equal(r.status, 429);
  assert.equal(r.retryAfter, "9");
  assert.equal(f.calls.length, 2);
});

test("a provider that rejects reasoning_effort is retried once without it", async () => {
  const ps = providersFromEnv({ LLM_API_KEY: "k", LLM_BASE_URL: "https://api.cerebras.ai/v1", LLM_MODEL: "gpt-oss-120b" });
  const f = fakeFetch([{ status: 400, body: { error: { message: "Unknown parameter: reasoning_effort" } } }]);
  const r = await callWithFailover(ps, [{ role: "user", content: "hi" }], f);
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].reasoning, "low");
  assert.equal(f.calls[1].reasoning, undefined);
});
