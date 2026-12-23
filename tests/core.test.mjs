import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import path from "node:path";
import initSqlJs from "sql.js";
import { createEngine, checkSql, extractNumbers, verifyNumbers, ask, searchIndex, buildIndex, formatToolResult, RETRY_NUDGE } from "../public/core.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const dbBytes = new Uint8Array(gunzipSync(readFileSync(path.join(here, "..", "public", "data", "store.sqlite.gz"))));
const docs = JSON.parse(readFileSync(path.join(here, "..", "public", "data", "docs.json"), "utf8"));
const SQL = await initSqlJs();
const engine = createEngine({ SQL, dbBytes, docs });

test("SQL guard: only one SELECT, nothing that writes", () => {
  assert.equal(checkSql("SELECT 1").ok, true);
  assert.equal(checkSql("with t as (select 1) select * from t;").ok, true);
  assert.equal(checkSql("DELETE FROM orders").ok, false);
  assert.equal(checkSql("SELECT 1; DROP TABLE orders").ok, false);
  assert.equal(checkSql("PRAGMA table_info(orders)").ok, false);
  assert.equal(checkSql("select * from orders where channel = 'Direct'").ok, true);
  const r = engine.runSql("UPDATE products SET price = 0");
  assert.equal(r.ok, false);
});

test("run_sql returns rows and caps them", () => {
  const r = engine.runSql("SELECT month, net_revenue FROM monthly_summary ORDER BY month DESC LIMIT 1");
  assert.equal(r.ok, true);
  assert.deepEqual(r.columns, ["month", "net_revenue"]);
  assert.deepEqual(r.rows[0], ["2026-10", 26066.95]);
  const big = engine.runSql("SELECT * FROM orders");
  assert.equal(big.ok, true);
  assert.equal(big.row_count, 200);
  assert.equal(big.truncated, true);
  const bad = engine.runSql("SELECT nope FROM orders");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /no such column/);
});

test("views agree with the raw tables", () => {
  const a = engine.runSql("SELECT ROUND(SUM(total - refunded_amount), 2) FROM orders WHERE order_date LIKE '2026-10%'").rows[0][0];
  const b = engine.runSql("SELECT net_revenue FROM monthly_summary WHERE month = '2026-10'").rows[0][0];
  assert.equal(a, b);
  const units = engine.runSql("SELECT SUM(quantity) FROM items WHERE sku = 'CAN-8-VAN' AND month = '2026-10'").rows[0][0];
  const unitsView = engine.runSql("SELECT units FROM product_margin WHERE sku = 'CAN-8-VAN' AND month = '2026-10'").rows[0][0];
  assert.equal(units, unitsView);
});

test("document search finds the right passage", () => {
  const idx = buildIndex(docs);
  const free = searchIndex(idx, "free shipping threshold", 3);
  assert.equal(free[0].section, "Shipping policy");
  const roas = engine.searchDocs("how is ROAS defined");
  assert.match(roas[0].section, /ROAS/);
  const reorder = engine.searchDocs("reorder point days of cover");
  assert.ok(reorder.some((r) => /days of cover/i.test(r.section) || /reorder/i.test(r.section)));
});

test("number extraction skips dates, years and small counts", () => {
  const nums = extractNumbers("In 2026-10 (October 2026) net revenue was $26,066.95 across 453 orders, 3 channels, ROAS 3.2, refund rate 3.7%, about 26.1k.");
  const values = nums.map((n) => n.value);
  assert.deepEqual(values, [26066.95, 453, 3.2, 3.7, 26100]);
  assert.equal(nums[3].isPct, true);
  const sku = extractNumbers("CAN-14-VAN (14oz) sold 68 units; the 8oz jar sold 163. Stock 140, lead time 21 days, 25.8 days of cover, USD 99,999.00.");
  assert.deepEqual(sku.map((n) => n.value), [68, 163, 140, 21, 25.8, 99999]);
  // Sizes with a space ("14 oz", "100 ml") are product attributes, not figures.
  assert.deepEqual(extractNumbers("Cedar & Smoke 3-Wick Candle 14 oz and the 100 ml diffuser: 68 units, 27.6 days of cover.").map((n) => n.value), [68, 27.6]);
});

test("verification accepts rounded numbers and flags invented ones", () => {
  const results = [engine.runSql("SELECT month, orders, net_revenue, 1.0 * returning_orders / orders AS repeat_rate FROM monthly_summary WHERE month = '2026-10'")];
  const good = verifyNumbers("October 2026: 453 orders, net revenue USD 26,066.95 (about 26,067, or 26.1k). Repeat rate 29.8%.", results);
  assert.equal(good.unverified.length, 0, JSON.stringify(good.unverified));
  const bad = verifyNumbers("October 2026: 453 orders and net revenue of USD 31,000.00.", results);
  assert.equal(bad.unverified.length, 1);
  assert.equal(bad.unverified[0].value, 31000);
  // A change reported as "down 4.2%" is backed by a -4.2 in the results (sign-insensitive).
  const signed = [{ ok: true, columns: ["aov_pct_change"], rows: [[-4.2]] }];
  assert.equal(verifyNumbers("Average order value went down 4.2%.", signed).unverified.length, 0);
  assert.equal(verifyNumbers("Average order value went down 5.1%.", signed).unverified.length, 1);
  // Unicode hyphens in dates are not numbers; numbers quoted from a document passage are backed by it.
  const docRes = [{ ok: true, results: engine.searchDocs("reorder rule") }];
  const v = verifyNumbers("Between 2026\u201110\u201102 and 2026\u201110\u201131, velocity uses the last 30 days and a 7-day buffer.", docRes);
  assert.equal(v.unverified.length, 0, JSON.stringify(v.unverified));
  // Dates written with month names are not numbers either.
  assert.deepEqual(extractNumbers("Sales from Oct 2 to Oct 31, 2026 and 31 October: 453 orders.").map((n) => n.value), [453]);
});

// A scripted model: first call asks for SQL, second call answers with the numbers it got back.
function scriptedLLM(sql, answerFrom) {
  let n = 0;
  return async (messages) => {
    n++;
    if (n === 1) {
      return { content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "run_sql", arguments: JSON.stringify({ sql }) } }] };
    }
    const toolMsg = messages[messages.length - 1];
    assert.equal(toolMsg.role, "tool");
    const data = JSON.parse(toolMsg.content);
    return { content: answerFrom(data), tool_calls: [] };
  };
}

test("full loop: tool call, result, answer, verification", async () => {
  const events = [];
  const callLLM = scriptedLLM(
    "SELECT month, net_revenue FROM monthly_summary ORDER BY month DESC LIMIT 1",
    (data) => `Net revenue in ${data.rows[0][0]} was USD ${data.rows[0][1].toLocaleString("en-US", { minimumFractionDigits: 2 })}.`
  );
  const out = await ask({ engine, question: "What was net revenue last month?", callLLM, onEvent: (e) => events.push(e.type) });
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].result.ok, true);
  assert.match(out.answer, /26,066\.95/);
  assert.equal(out.verification.unverified.length, 0);
  assert.deepEqual(events, ["tool_call", "tool_result", "answer"]);
  assert.equal(out.messages.at(-1).role, "assistant");
});

test("full loop: a cut-off tool call (provider tool_use_failed) is retried once with a nudge", async () => {
  let n = 0;
  const seen = [];
  const callLLM = async (messages) => {
    n++;
    seen.push(messages);
    if (n === 1) throw new Error('groq returned 400: {"error":{"message":"Failed to parse tool call arguments as JSON","code":"tool_use_failed"}}');
    if (n === 2) return { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "run_sql", arguments: JSON.stringify({ sql: "SELECT orders FROM monthly_summary WHERE month = '2026-10'" }) } }] };
    return { content: "453 orders.", tool_calls: [] };
  };
  const out = await ask({ engine, question: "orders?", callLLM });
  assert.equal(n, 3);
  assert.equal(seen[1].at(-1), RETRY_NUDGE, "the retry carries the nudge");
  assert.notEqual(seen[2].at(-1).role, "system", "the nudge does not stay in the conversation");
  assert.equal(out.answer, "453 orders.");
  assert.equal(out.verification.unverified.length, 0);
  // Two failures in a row surface a readable error instead of the provider's JSON.
  const always = async () => { throw new Error("tool_use_failed"); };
  await assert.rejects(() => ask({ engine, question: "x", callLLM: always }), /invalid query twice/);
  // Other errors are not retried.
  let calls = 0;
  const other = async () => { calls++; throw new Error("network down"); };
  await assert.rejects(() => ask({ engine, question: "x", callLLM: other }), /network down/);
  assert.equal(calls, 1);
});

test("full loop: an SQL error goes back to the model instead of crashing", async () => {
  let n = 0;
  const callLLM = async (messages) => {
    n++;
    if (n === 1) return { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "run_sql", arguments: JSON.stringify({ sql: "SELECT bogus FROM nowhere" }) } }] };
    const last = messages.at(-1);
    assert.equal(last.role, "tool");
    assert.match(last.content, /no such table/);
    return { content: "The table does not exist.", tool_calls: [] };
  };
  const out = await ask({ engine, question: "x", callLLM });
  assert.equal(out.steps[0].result.ok, false);
  assert.equal(out.answer, "The table does not exist.");
});

test("tool results are compact text for the model", () => {
  const r = engine.runSql("SELECT * FROM products");
  const txt = formatToolResult(r);
  const parsed = JSON.parse(txt);
  assert.equal(parsed.row_count, 13);
  assert.equal(parsed.columns[0], "sku");
  const d = formatToolResult({ ok: true, results: engine.searchDocs("discount codes") });
  assert.match(d, /WELCOME10/);
  // The policy doc must agree with the data.
  const codes = engine.runSql("SELECT DISTINCT discount_code FROM orders WHERE discount_code IS NOT NULL").rows.map((x) => x[0]).sort();
  assert.deepEqual(codes, ["BFCM25", "SET20", "WELCOME10"]);
  for (const c of codes) assert.match(d, new RegExp(c));
});

test("monthly_pnl view: net profit subtracts cost of goods, ads and fixed costs", () => {
  const r = engine.runSql("SELECT net_revenue, cogs, ad_spend, fixed_costs, net_profit FROM monthly_pnl WHERE month = '2026-10'");
  assert.equal(r.ok, true, r.error);
  const [net_revenue, cogs, ad_spend, fixed_costs, net_profit] = r.rows[0];
  assert.equal(net_revenue, 26066.95);
  assert.ok(cogs > 7000 && cogs < 9000, String(cogs));
  assert.equal(Math.round((net_revenue - cogs - ad_spend - fixed_costs) * 100) / 100, net_profit);
  assert.equal(net_profit, 8741.8);
});

test("the planted findings are reachable with simple SQL", () => {
  const roas = engine.runSql(`SELECT channel, ROUND(SUM(net_revenue) / SUM(ad_spend), 2) AS roas FROM channel_monthly
    WHERE month >= '2026-03' AND ad_spend IS NOT NULL GROUP BY channel ORDER BY roas`);
  assert.equal(roas.rows[0][0], "TikTok Ads");
  assert.ok(roas.rows[0][1] < 1.5);
  const cover = engine.runSql(`SELECT p.sku, p.stock_on_hand, p.lead_time_days,
      ROUND(p.stock_on_hand / (1.0 * (SELECT SUM(quantity) FROM items i WHERE i.sku = p.sku AND i.order_date >= '2026-10-02') / 30), 1) AS days_of_cover
    FROM products p ORDER BY days_of_cover LIMIT 1`);
  assert.equal(cover.rows[0][0], "CAN-8-VAN");
  // Below the reorder point defined in the docs (lead time + 7 days of buffer).
  assert.ok(cover.rows[0][3] < cover.rows[0][2] + 7, JSON.stringify(cover.rows[0]));
});
