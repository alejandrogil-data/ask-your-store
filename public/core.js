// Ask your store — engine. Plain ES module, runs in the browser and in Node (tests).
// It owns: the SQLite database (sql.js), the document search, the tool definitions,
// the tool-calling loop and the number verification of the final answer.

export const DATA_START = "2024-11-01";
export const DATA_END = "2026-10-31";
export const LATEST_MONTH = "2026-10";
export const MAX_ROWS = 200;
export const MAX_TOOL_ROUNDS = 6;

export const SCHEMA_TEXT = `Tables (SQLite):
orders(order_id INTEGER, order_date 'YYYY-MM-DD', order_hour 0-23, customer_id INTEGER, customer_type 'New'|'Returning', channel, financial_status 'paid'|'refunded', fulfillment_status, subtotal, discount_code, discount_amount, shipping, taxes, total, refunded_amount, payment_method, shipping_province, shipping_country)
order_items(order_id, sku, quantity, unit_price, line_discount, line_total)
products(sku, product, category, price, unit_cost, stock_on_hand, lead_time_days)
ad_spend(date 'YYYY-MM-DD', channel, spend, impressions, clicks)   -- only Meta Ads, Google Ads, TikTok Ads
monthly_expenses(month 'YYYY-MM', category, amount)                 -- fixed costs per month
Views (use them, they already join and derive the month):
items(order_id, order_date, month, channel, customer_id, customer_type, financial_status, sku, product, category, quantity, unit_price, line_discount, line_total, unit_cost, cost, gross_profit)
monthly_summary(month, orders, gross_sales, refunds, net_revenue, avg_order_value, returning_orders, new_customers)
product_margin(sku, product, category, month, units, revenue, cost, gross_profit)
channel_monthly(month, channel, orders, net_revenue, new_customers, ad_spend)
monthly_pnl(month, orders, net_revenue, cogs, gross_profit, ad_spend, fixed_costs, net_profit)   -- the monthly P&L; cogs counts paid orders only
Month of an order: substr(order_date, 1, 7). Channels: Meta Ads, Google Ads, TikTok Ads (from 2026-03), Email, Organic Search, Direct, Referral.
Money is USD. Data covers ${DATA_START} to ${DATA_END}; the latest complete month is ${LATEST_MONTH}.`;

export const SYSTEM_PROMPT = `You are the data assistant of Ember & Oak Candle Co., a small Shopify store (demo data). You answer questions from the store owner about sales, products, customers, marketing and inventory.

Rules:
1. Every number in your answer must come from a run_sql result. Never estimate, never compute in your head: do all arithmetic in SQL (SUM, ROUND, divisions, percentages). If you need a ratio, compute it in the query.
2. Use search_docs for questions about policies, products, definitions (how ROAS, CAC, days of cover, refund rate are defined) before writing SQL for them, and follow those definitions.
3. SQLite dialect: use strftime, substr, julianday; use ROUND(x, 2); cast with 1.0 * a / b for decimals; no FULL OUTER JOIN. Limit results to what the answer needs (ORDER BY ... LIMIT). Months are strings like '2026-10'.
4. If the question is ambiguous about the period, use the latest complete month (${LATEST_MONTH}) or the last 12 months and say which one you used.
5. Answer in the language of the question, briefly: the key numbers first, then one or two lines of context. Format money with two decimals (e.g. 26,066.95) and percentages with one decimal. Say which period the numbers refer to.
6. If the data cannot answer the question, say so plainly and say what is missing. Do not invent.
7. Inventory and reorder questions: apply the store's reorder rule literally. Daily velocity = units sold over ALL orders of the last 30 days of data (order_date between '2026-10-02' and '2026-10-31'; do not filter by financial_status), divided by 30. Days of cover = stock_on_hand / daily velocity. Reorder point = lead_time_days + 7. A SKU must be reordered when days of cover is at or below the reorder point (use <=, not <). Return the full per-SKU table when asked what to reorder.
8. Profit questions: use the monthly_pnl view. Net profit = net revenue - cost of goods sold - ad spend - fixed costs (monthly_expenses); gross profit = net revenue - cost of goods sold. Never call "revenue minus ads and fixed costs" a net profit: the cost of goods is always part of it.
9. Keep each SQL statement compact: one statement, written on a single line, no long chains of CTEs or scalar subqueries. For a month-to-month comparison, first select both months from monthly_summary or monthly_pnl in one short query, then compute the differences and percentage changes in a second short query (so every number you report appears in a result).

${SCHEMA_TEXT}`;

export const TOOLS = [
  {
    type: "function",
    function: {
      name: "run_sql",
      description: "Run a read-only SQL SELECT query against the store database and get the rows back. Use it for every number you report.",
      parameters: {
        type: "object",
        properties: { sql: { type: "string", description: "One SELECT statement in SQLite dialect." } },
        required: ["sql"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_docs",
      description: "Search the store's documents: policies (shipping, returns, discount codes, reorder rule), product catalog and metric definitions. Returns the most relevant passages.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "What to look for, in a few words." } },
        required: ["query"],
      },
    },
  },
];

// ---------------------------------------------------------------- SQL guard
const FORBIDDEN = /\b(attach|detach|pragma|insert|update|delete|drop|alter|create|replace|vacuum|reindex|load_extension|writefile|readfile)\b/i;

export function checkSql(sql) {
  const s = String(sql || "").trim().replace(/;\s*$/, "");
  if (!s) return { ok: false, error: "Empty query." };
  if (s.includes(";")) return { ok: false, error: "Only one statement is allowed." };
  if (!/^(select|with)\b/i.test(s)) return { ok: false, error: "Only SELECT queries are allowed." };
  const m = s.match(FORBIDDEN);
  if (m) return { ok: false, error: `Keyword not allowed: ${m[0]}.` };
  return { ok: true, sql: s };
}

// ---------------------------------------------------------------- BM25 search
const STOP = new Set("the a an and or of to in on for is are be with by as at it its this that from what how which who do does".split(" "));

export function tokenize(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9%$.\s-]/g, " ").split(/[\s.\-]+/).filter((t) => t && !STOP.has(t));
}

export function buildIndex(docs) {
  const index = docs.map((d) => {
    const tokens = tokenize(`${d.doc} ${d.section} ${d.text}`);
    const tf = new Map();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    return { doc: d, tf, len: tokens.length };
  });
  const df = new Map();
  for (const e of index) for (const t of e.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avgLen = index.reduce((a, e) => a + e.len, 0) / Math.max(1, index.length);
  return { index, df, avgLen, n: index.length };
}

export function searchIndex(idx, query, k = 4) {
  const q = tokenize(query);
  const K1 = 1.4, B = 0.75;
  const scored = idx.index.map((e) => {
    let score = 0;
    for (const t of q) {
      const f = e.tf.get(t);
      if (!f) continue;
      const n = idx.df.get(t) || 0;
      const idf = Math.log(1 + (idx.n - n + 0.5) / (n + 0.5));
      score += idf * (f * (K1 + 1)) / (f + K1 * (1 - B + (B * e.len) / idx.avgLen));
    }
    return { score, doc: e.doc };
  });
  return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, k).map((s) => ({ ...s.doc, score: Math.round(s.score * 100) / 100 }));
}

// ---------------------------------------------------------------- engine
export const EXTRA_VIEWS = `CREATE VIEW IF NOT EXISTS monthly_pnl AS
SELECT ms.month, ms.orders, ms.net_revenue,
       COALESCE(c.cogs, 0) AS cogs,
       ROUND(ms.net_revenue - COALESCE(c.cogs, 0), 2) AS gross_profit,
       COALESCE(a.ad_spend, 0) AS ad_spend,
       COALESCE(f.fixed_costs, 0) AS fixed_costs,
       ROUND(ms.net_revenue - COALESCE(c.cogs, 0) - COALESCE(a.ad_spend, 0) - COALESCE(f.fixed_costs, 0), 2) AS net_profit
FROM monthly_summary ms
LEFT JOIN (SELECT month, ROUND(SUM(cost), 2) AS cogs FROM items WHERE financial_status = 'paid' GROUP BY month) c ON c.month = ms.month
LEFT JOIN (SELECT substr(date, 1, 7) AS month, ROUND(SUM(spend), 2) AS ad_spend FROM ad_spend GROUP BY 1) a ON a.month = ms.month
LEFT JOIN (SELECT month, ROUND(SUM(amount), 2) AS fixed_costs FROM monthly_expenses GROUP BY month) f ON f.month = ms.month`;

export function createEngine({ SQL, dbBytes, docs }) {
  const db = new SQL.Database(dbBytes);
  // Views added after the database was built live here, so an older store.sqlite still has them.
  try { db.run(EXTRA_VIEWS); } catch (e) { /* already present or unsupported: the base views still work */ }
  const idx = buildIndex(docs || []);

  function runSql(sql) {
    const chk = checkSql(sql);
    if (!chk.ok) return { ok: false, error: chk.error };
    let stmt;
    try {
      stmt = db.prepare(chk.sql);
      const columns = stmt.getColumnNames();
      const rows = [];
      let truncated = false;
      while (stmt.step()) {
        if (rows.length >= MAX_ROWS) { truncated = true; break; }
        rows.push(stmt.get());
      }
      return { ok: true, columns, rows, row_count: rows.length, truncated };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    } finally {
      if (stmt) stmt.free();
    }
  }

  function searchDocs(query) {
    return searchIndex(idx, query, 4);
  }

  function runTool(name, args) {
    if (name === "run_sql") return runSql(args.sql);
    if (name === "search_docs") return { ok: true, results: searchDocs(args.query) };
    return { ok: false, error: `Unknown tool ${name}` };
  }

  return { db, runSql, searchDocs, runTool };
}

// Compact text version of a tool result for the model.
export function formatToolResult(result) {
  if (!result.ok) return JSON.stringify({ error: result.error });
  if (result.results) {
    return JSON.stringify({ passages: result.results.map((r) => ({ doc: r.doc, section: r.section, text: r.text })) });
  }
  const out = { columns: result.columns, rows: result.rows.slice(0, 60), row_count: result.row_count };
  if (result.truncated || result.rows.length > 60) out.note = `showing ${out.rows.length} of ${result.row_count}${result.truncated ? "+" : ""} rows`;
  return JSON.stringify(out);
}

// ---------------------------------------------------------------- number verification
// A number: optional USD/$ prefix, thousands separators, decimals, % or k suffix. Not part of a
// word, a SKU ("CAN-14-VAN") or a unit glued to it ("14oz").
// A number followed by a size unit ("14 oz", "100 ml") is a product attribute, not a figure to verify.
const NUM_RE = /(?<![\w.])(?<![A-Za-z]-)[-+]?(?:USD\s?|\$)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s?(?:%|k(?![a-z])|K(?![a-z]))?(?![\w])(?!-[A-Za-z])(?!\s?(?:oz|ml|g|kg|lbs?|cm|mm)\b)/g;
const DATE_RE = /\b\d{4}-\d{2}(?:-\d{2})?\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;
// Dates written with a month name: "Oct 31", "31 October 2026", "Sept. 2nd".
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const WORD_DATE_RE = new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4})?|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+\\d{4})?`, "gi");

export function extractNumbers(text) {
  // Unicode hyphens and dashes (U+2010..U+2015, U+2212) become plain hyphens so dates and negatives are recognised.
  const cleaned = String(text).replace(/[\u2010-\u2015\u2212]/g, "-").replace(DATE_RE, " ").replace(WORD_DATE_RE, " ");
  const out = [];
  for (const m of cleaned.matchAll(NUM_RE)) {
    const raw = m[0].trim();
    let s = raw.replace(/USD\s?|\$|,|\+/g, "").trim();
    let mult = 1;
    if (/k$/i.test(s)) { mult = 1000; s = s.slice(0, -1).trim(); }
    const isPct = s.endsWith("%");
    if (isPct) s = s.slice(0, -1).trim();
    const value = parseFloat(s) * mult;
    if (!Number.isFinite(value)) continue;
    const decimals = (s.split(".")[1] || "").length;
    // Skip years and small integers used as words ("3 channels", "top 5").
    if (!isPct && decimals === 0 && mult === 1 && Number.isInteger(value) && ((value >= 1990 && value <= 2100) || Math.abs(value) <= 12)) continue;
    // "26.1k" shows one decimal of thousands: precision is 10^(decimals-3).
    out.push({ raw, value, isPct, decimals: mult === 1000 ? decimals - 3 : decimals });
  }
  return out;
}

function* evidenceValues(toolResults) {
  for (const r of toolResults) {
    if (!r || !r.ok) continue;
    // Numbers quoted from the store's documents (a policy threshold, a lead time) are backed by the passage.
    if (r.results) {
      for (const p of r.results) for (const n of extractNumbers(`${p.section || ""} ${p.text || ""}`)) yield n.value;
      continue;
    }
    if (!r.rows) continue;
    for (const row of r.rows) {
      for (const cell of row) {
        if (typeof cell === "number") yield cell;
        else if (typeof cell === "string" && /^-?\d+(\.\d+)?$/.test(cell.trim())) yield parseFloat(cell);
      }
    }
  }
}

function matches(answerNum, evidence) {
  const { value, decimals, isPct } = answerNum;
  // Sign-insensitive: "down 4.2%" is backed by a -4.2 in the results, and "-$120" by 120.
  const candidates = [Math.abs(evidence)];
  if (isPct) candidates.push(Math.abs(evidence) * 100);
  const target = Math.abs(value);
  for (const c of candidates) {
    // Same number once rounded to the precision the answer shows (plus a tiny tolerance for 0.5 rounding ties).
    const f = Math.pow(10, Math.max(-6, Math.min(decimals, 6)));
    if (Math.abs(Math.round(c * f) / f - target) <= 0.5 / f + 1e-9) return true;
  }
  return false;
}

export function verifyNumbers(answerText, toolResults) {
  const nums = extractNumbers(answerText);
  const evidence = Array.from(evidenceValues(toolResults));
  const checked = nums.map((n) => ({ ...n, verified: evidence.some((e) => matches(n, e)) }));
  return { numbers: checked, unverified: checked.filter((n) => !n.verified), total: checked.length };
}

// ---------------------------------------------------------------- the loop
function parseArgs(call) {
  try { return JSON.parse(call.function.arguments || "{}"); } catch { return {}; }
}

/**
 * Ask one question. `callLLM(messages, tools)` must return an OpenAI-style assistant message
 * ({ content, tool_calls }). `history` is the previous conversation (user/assistant messages only).
 * Returns { answer, steps, verification, messages }.
 */
// Some providers reject a tool call whose arguments were cut off or are not valid JSON
// (Groq answers 400 "tool_use_failed"). That is a generation hiccup, not a user error: retry once
// with a nudge to write a shorter, single-line statement before giving up.
const TOOL_CALL_FAILURE_RE = /tool_use_failed|Failed to parse tool call|failed_generation/i;
export const RETRY_NUDGE = {
  role: "system",
  content: "Your previous tool call was not valid JSON (it was probably cut off). Call the tool again with ONE short SQL statement written on a single line; prefer the summary tables and views over nested subqueries.",
};
export async function callModelWithRetry(callLLM, messages) {
  try {
    return await callLLM(messages, TOOLS);
  } catch (e) {
    if (!TOOL_CALL_FAILURE_RE.test(String((e && e.message) || e))) throw e;
    try {
      return await callLLM([...messages, RETRY_NUDGE], TOOLS);
    } catch (e2) {
      if (TOOL_CALL_FAILURE_RE.test(String((e2 && e2.message) || e2))) {
        throw new Error("The model produced an invalid query twice in a row. Please ask again, perhaps with a narrower question.");
      }
      throw e2;
    }
  }
}

export async function ask({ engine, history = [], question, callLLM, onEvent = () => {} }) {
  const messages = [{ role: "system", content: SYSTEM_PROMPT }, ...history, { role: "user", content: question }];
  const steps = [];
  const toolResults = [];
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const msg = await callModelWithRetry(callLLM, messages);
    const calls = msg.tool_calls || [];
    if (!calls.length) {
      const answer = (msg.content || "").trim();
      const verification = verifyNumbers(answer, toolResults);
      onEvent({ type: "answer", answer, verification });
      return { answer, steps, verification, messages: [...messages, { role: "assistant", content: answer }] };
    }
    messages.push({ role: "assistant", content: msg.content || null, tool_calls: calls });
    for (const call of calls) {
      const name = call.function.name;
      const args = parseArgs(call);
      onEvent({ type: "tool_call", name, args });
      const result = engine.runTool(name, args);
      toolResults.push(result);
      steps.push({ name, args, result });
      onEvent({ type: "tool_result", name, args, result });
      messages.push({ role: "tool", tool_call_id: call.id, name, content: formatToolResult(result) });
    }
  }
  const answer = "I could not finish the analysis in the allowed number of steps. Try a narrower question.";
  onEvent({ type: "answer", answer, verification: { numbers: [], unverified: [], total: 0 } });
  return { answer, steps, verification: { numbers: [], unverified: [], total: 0 }, messages };
}

// Inflate a gzip ArrayBuffer in the browser (DecompressionStream) — used by app.js.
export async function gunzip(buffer) {
  if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream unavailable");
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([buffer]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
