import { createEngine, ask, gunzip, TOOLS } from "./core.js";

const SQLJS_DIR = "https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.13.0/";
const PRESETS = {
  groq: { base: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b" },
  gemini: { base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
  custom: { base: "", model: "" },
};
const SUGGESTIONS = [
  "How did October 2026 compare with October 2025?",
  "Which products made the most gross profit in the last 12 months?",
  "Which paid channel has the worst ROAS since March 2026, and what is its CAC?",
  "Which SKUs should I reorder now, using the store's reorder rule?",
  "What is the refund rate by product? Which one is the worst?",
  "What share of orders come from returning customers, month by month in 2026?",
  "What is our free shipping threshold and how many October orders used it?",
  "What was net profit in October 2026 after ads and fixed costs?",
];

const $ = (id) => document.getElementById(id);
const els = {
  status: $("status"), chat: $("chat"), form: $("ask-form"), question: $("question"), askBtn: $("ask-btn"),
  suggestions: $("suggestions"), evidence: $("evidence"), evidenceSub: $("evidence-sub"),
  settings: $("settings"), settingsBtn: $("settings-btn"), provider: $("s-provider"), base: $("s-base"), model: $("s-model"),
  key: $("s-key"), baseWrap: $("s-base-wrap"), modelWrap: $("s-model-wrap"), keyWrap: $("s-key-wrap"),
  save: $("s-save"), cancel: $("s-cancel"), clear: $("s-clear"),
};

let engine = null;
let history = [];
let busy = false;
// ?mock=1 swaps the model for a scripted stand-in (used by the automated UI check).
const MOCK = new URLSearchParams(location.search).get("mock") === "1" || window.AYS_MOCK === true;
let mockLLM = null;

// ------------------------------------------------------------------ settings (own key, optional)
function loadSettings() {
  try { return JSON.parse(localStorage.getItem("ays-settings") || "null") || { provider: "server" }; } catch { return { provider: "server" }; }
}
function saveSettings(s) { try { localStorage.setItem("ays-settings", JSON.stringify(s)); } catch { /* storage unavailable */ } }
let settings = loadSettings();

function refreshSettingsForm() {
  const p = els.provider.value;
  const own = p !== "server";
  els.keyWrap.hidden = !own;
  els.modelWrap.hidden = !own;
  els.baseWrap.hidden = p !== "custom";
  if (own && !els.model.value) els.model.value = PRESETS[p]?.model || "";
  if (p === "custom" && !els.base.value) els.base.value = settings.base || "";
}
els.settingsBtn.addEventListener("click", () => {
  els.provider.value = settings.provider || "server";
  els.model.value = settings.model || "";
  els.base.value = settings.base || "";
  els.key.value = settings.key || "";
  refreshSettingsForm();
  els.settings.showModal();
});
els.provider.addEventListener("change", () => { els.model.value = PRESETS[els.provider.value]?.model || ""; refreshSettingsForm(); });
els.cancel.addEventListener("click", () => els.settings.close());
els.clear.addEventListener("click", () => { settings = { provider: "server" }; saveSettings(settings); els.settings.close(); setStatus(); });
els.settings.querySelector("form").addEventListener("submit", () => {
  const p = els.provider.value;
  settings = p === "server" ? { provider: "server" } : {
    provider: p,
    base: (p === "custom" ? els.base.value : PRESETS[p].base).trim().replace(/\/$/, ""),
    model: els.model.value.trim() || PRESETS[p].model,
    key: els.key.value.trim(),
  };
  saveSettings(settings);
  setStatus();
});

// ------------------------------------------------------------------ model calls
// Free model tiers are limited per minute. A 429 is waited out (the server says how long) and retried
// twice before giving up, with the countdown shown in the chat bubble.
let onWait = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitOut(seconds, why) {
  for (let s = seconds; s > 0; s--) { onWait(`${why} Retrying in ${s} s…`); await sleep(1000); }
  onWait("Retrying…");
}

async function callLLM(messages) {
  if (MOCK) {
    if (!mockLLM) mockLLM = (await import("./mock.js")).createMockLLM();
    return mockLLM(messages);
  }
  for (let attempt = 0; ; attempt++) {
    const out = await callOnce(messages);
    if (!out.rateLimited || attempt >= 2) {
      if (out.rateLimited) throw new Error(out.message);
      return out.message;
    }
    await waitOut(out.retryAfter, "The model provider is busy (free tier limit).");
  }
}

async function callOnce(messages) {
  if (settings.provider !== "server") {
    if (!settings.key) throw new Error("No API key saved. Open Settings and paste your key, or switch back to the shared demo key.");
    const payload = { model: settings.model, messages, tools: TOOLS, tool_choice: "auto", temperature: 0.1, max_tokens: 1600 };
    if (/gpt-oss/i.test(settings.model)) payload.reasoning_effort = "low";
    const res = await fetch(`${settings.base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${settings.key}` },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    if (res.status === 429) return { rateLimited: true, retryAfter: Math.min(30, Math.max(5, Number(res.headers.get("retry-after")) || 12)), message: `${settings.provider} is rate-limiting your key (429). Wait a minute and ask again.` };
    if (!res.ok) throw new Error(`${settings.provider} returned ${res.status}: ${text.slice(0, 300)}`);
    const data = JSON.parse(text);
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error("The provider returned no message.");
    return { message: msg };
  }
  const res = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages }) });
  const data = await res.json().catch(() => ({ error: "bad_json" }));
  if (!res.ok) {
    if (data.error === "provider_quota") return { rateLimited: true, retryAfter: Math.min(30, Math.max(5, Number(data.retry_after) || 12)), message: "The model provider is rate-limiting the shared key right now (free tier). Wait a minute and ask again, or use your own key in Settings." };
    const hints = {
      not_configured: "The demo key is not configured on the server yet. You can use your own free key in Settings.",
      quota: "The shared demo key hit its daily limit. Use your own free key in Settings, or come back tomorrow.",
    };
    throw new Error(hints[data.error] || `Server error (${res.status}): ${data.detail || data.error || "unknown"}`);
  }
  return { message: data.message };
}

// ------------------------------------------------------------------ rendering helpers
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (v) => (typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 2 })) : v === null ? "" : String(v));

function setStatus(text, cls) {
  if (text) { els.status.textContent = text; els.status.className = `status ${cls || ""}`; return; }
  const own = MOCK ? " · mock model" : settings.provider !== "server" ? ` · own key (${settings.model})` : "";
  els.status.textContent = `Ready · 7,763 orders · 13 SKUs${own}`;
  els.status.className = "status ready";
}

function addMsg(role, html, cls = "") {
  const div = document.createElement("div");
  div.className = `msg ${role} ${cls}`.trim();
  div.innerHTML = html;
  els.chat.appendChild(div);
  els.chat.scrollTop = els.chat.scrollHeight;
  return div;
}

// Minimal markdown for model answers: bold, inline code, bullet lists and pipe tables. Input is already escaped.
function markdownToHtml(html) {
  html = html.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`\n]+)`/g, "<code>$1</code>");
  const lines = html.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(cells(lines[i])); i++; }
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*]\s+/, "")); i++; }
      out.push(`<ul>${items.map((it) => `<li>${it}</li>`).join("")}</ul>`);
      continue;
    }
    if (/^\s*#{1,6}\s+/.test(line)) { out.push(`<p><b>${line.replace(/^\s*#{1,6}\s+/, "")}</b></p>`); i++; continue; }
    if (line.trim() === "") { i++; continue; }
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== "" && !/^\s*([-*]\s+|\||#{1,6}\s+)/.test(lines[i])) { para.push(lines[i]); i++; }
    out.push(`<p>${para.join("<br>")}</p>`);
  }
  return out.join("");
}

function renderAnswer(div, answer, verification, steps) {
  let html = esc(answer);
  for (const n of verification.unverified) {
    const safe = esc(n.raw).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    html = html.replace(new RegExp(`(?<![\\w])${safe}(?![\\w])`), (m) => `<mark title="This number does not appear in any query result">${m}</mark>`);
  }
  const t = verification.total, u = verification.unverified.length;
  let badge = "";
  if (t > 0 && u === 0) badge = `<span class="badge ok">✓ ${t} number${t > 1 ? "s" : ""} verified against query results</span>`;
  else if (u > 0) badge = `<span class="badge warn">⚠ ${u} of ${t} numbers not found in query results</span>`;
  const sqlSteps = steps.filter((s) => s.name === "run_sql").length;
  const docSteps = steps.filter((s) => s.name === "search_docs").length;
  const line = steps.length ? `<div class="steps-line">${sqlSteps} quer${sqlSteps === 1 ? "y" : "ies"}${docSteps ? `, ${docSteps} document lookup${docSteps > 1 ? "s" : ""}` : ""} — see Evidence</div>` : "";
  div.className = "msg bot";
  div.innerHTML = `${markdownToHtml(html)}${badge ? "<br>" + badge : ""}${line}`;
  els.chat.scrollTop = els.chat.scrollHeight;
}

function tableHtml(result) {
  const rows = result.rows.slice(0, 20);
  const numeric = result.columns.map((_, i) => rows.length > 0 && rows.every((r) => typeof r[i] === "number" || r[i] === null));
  const head = result.columns.map((c, i) => `<th class="${numeric[i] ? "num" : ""}">${esc(c)}</th>`).join("");
  const body = rows.map((r) => `<tr>${r.map((v, i) => `<td class="${numeric[i] ? "num" : ""}">${esc(fmt(v))}</td>`).join("")}</tr>`).join("");
  const more = result.row_count > rows.length ? `<p class="muted" style="padding:6px 12px">Showing ${rows.length} of ${result.row_count}${result.truncated ? "+" : ""} rows</p>` : "";
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${more}`;
}

function chartHtml(result) {
  const rows = result.rows;
  if (rows.length < 2 || rows.length > 30) return "";
  const labelIdx = result.columns.findIndex((_, i) => rows.every((r) => typeof r[i] === "string"));
  const valIdx = result.columns.findIndex((_, i) => i !== labelIdx && rows.every((r) => typeof r[i] === "number"));
  if (labelIdx < 0 || valIdx < 0) return "";
  const vals = rows.map((r) => r[valIdx]);
  const max = Math.max(...vals.map(Math.abs)) || 1;
  const w = 420, rowH = 20, labelW = 140, h = rows.length * rowH + 6;
  const bars = rows.map((r, i) => {
    const v = r[valIdx];
    const bw = Math.max(1, (Math.abs(v) / max) * (w - labelW - 90));
    const y = i * rowH + 3;
    return `<text x="${labelW - 6}" y="${y + 14}" text-anchor="end">${esc(String(r[labelIdx]).slice(0, 24))}</text>
      <rect x="${labelW}" y="${y + 3}" width="${bw}" height="${rowH - 8}" rx="3"></rect>
      <text class="val" x="${labelW + bw + 6}" y="${y + 14}">${esc(fmt(v))}</text>`;
  }).join("");
  return `<div class="chart"><svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(result.columns[valIdx])} by ${esc(result.columns[labelIdx])}">${bars}</svg></div>`;
}

function stepHtml(step, i) {
  if (step.name === "search_docs") {
    const res = step.result.results || [];
    const body = res.length
      ? res.map((p) => `<div class="passage"><b>${esc(p.doc)} › ${esc(p.section)}</b>${esc(p.text)}</div>`).join("")
      : `<div class="err-box">No passage matched.</div>`;
    return `<div class="step"><div class="step-head"><span><span class="kind">Document search</span> · ${esc(step.args.query || "")}</span><span class="meta">step ${i + 1}</span></div>${body}</div>`;
  }
  const r = step.result;
  const meta = r.ok ? `${r.row_count}${r.truncated ? "+" : ""} row${r.row_count === 1 ? "" : "s"}` : "error";
  const body = r.ok ? tableHtml(r) + chartHtml(r) : `<div class="err-box">${esc(r.error)}</div>`;
  return `<div class="step"><div class="step-head"><span class="kind">SQL query</span><span class="meta">step ${i + 1} · ${meta}</span></div><pre>${esc(step.args.sql || "")}</pre>${body}</div>`;
}

function renderEvidence(steps, question) {
  els.evidenceSub.textContent = question ? `For: “${question.slice(0, 80)}${question.length > 80 ? "…" : ""}”` : "Queries and passages behind the latest answer";
  els.evidence.innerHTML = steps.length ? steps.map(stepHtml).join("") : `<p class="muted empty">The model answered without running a query.</p>`;
}

// ------------------------------------------------------------------ asking
async function handleQuestion(question) {
  if (busy || !engine || !question.trim()) return;
  busy = true;
  els.askBtn.disabled = true;
  els.question.value = "";
  els.suggestions.classList.add("hidden");
  addMsg("user", esc(question));
  const bot = addMsg("bot", "Thinking…", "thinking");
  onWait = (text) => { bot.textContent = text; };
  const steps = [];
  els.evidence.innerHTML = "";
  els.evidenceSub.textContent = "Working…";
  try {
    const out = await ask({
      engine, history, question, callLLM,
      onEvent: (e) => {
        if (e.type === "tool_call") bot.textContent = e.name === "run_sql" ? `Running query ${steps.length + 1}…` : `Reading the store documents…`;
        if (e.type === "tool_result") { steps.push({ name: e.name, args: e.args, result: e.result }); renderEvidence(steps, question); }
      },
    });
    renderAnswer(bot, out.answer, out.verification, out.steps);
    renderEvidence(out.steps, question);
    history = out.messages.filter((m) => m.role === "user" || (m.role === "assistant" && !m.tool_calls)).slice(1).slice(-8);
  } catch (e) {
    bot.className = "msg bot";
    bot.innerHTML = `<span class="err">${esc(e.message || String(e))}</span>`;
    renderEvidence(steps, question);
  } finally {
    busy = false;
    els.askBtn.disabled = false;
    els.question.focus();
  }
}

els.form.addEventListener("submit", (ev) => { ev.preventDefault(); handleQuestion(els.question.value); });
if (MOCK) SUGGESTIONS.push("test unverified number");
for (const s of SUGGESTIONS) {
  const b = document.createElement("button");
  b.type = "button"; b.className = "chip"; b.textContent = s;
  b.addEventListener("click", () => handleQuestion(s));
  els.suggestions.appendChild(b);
}

// ------------------------------------------------------------------ boot
async function loadDb() {
  // 1) gzip (small), 2) raw sqlite, 3) base64 inside JSON for hosts that refuse binary files.
  try {
    const gz = await fetch("data/store.sqlite.gz");
    if (!gz.ok) throw new Error(`HTTP ${gz.status}`);
    return await gunzip(await gz.arrayBuffer());
  } catch (e1) {
    try {
      const raw = await fetch("data/store.sqlite");
      if (!raw.ok) throw new Error(`HTTP ${raw.status}`);
      return new Uint8Array(await raw.arrayBuffer());
    } catch (e2) {
      const res = await fetch("data/store.json");
      if (!res.ok) throw new Error(`Could not download the database (${res.status})`);
      const { b64 } = await res.json();
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return await gunzip(bytes.buffer);
    }
  }
}

(async () => {
  try {
    const [SQL, dbBytes, docs] = await Promise.all([
      window.initSqlJs({ locateFile: (f) => SQLJS_DIR + f }),
      loadDb(),
      fetch("data/docs.json").then((r) => r.json()),
    ]);
    engine = createEngine({ SQL, dbBytes, docs });
    setStatus();
    addMsg("bot", "Hi! I answer questions about this store's data: sales, margins, refunds, ads, customers and stock, from Nov 2024 to Oct 2026. Every number comes from a SQL query you can inspect on the right. Try one of the examples or type your own question.");
    els.question.disabled = false;
    els.askBtn.disabled = false;
    els.question.focus();
  } catch (e) {
    setStatus("Could not load the database", "error");
    addMsg("bot", `<span class="err">Could not start: ${esc(e.message || e)}</span>`);
  }
})();
