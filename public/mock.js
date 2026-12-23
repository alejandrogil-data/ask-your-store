// Scripted stand-in for the model, used by the automated UI check (?mock=1). No network.
// It answers the sample questions with fixed SQL and writes the answer from the rows it gets back.
const SCRIPTS = [
  { match: /october 2026 compare/i, sql: "SELECT month, orders, net_revenue, avg_order_value FROM monthly_summary WHERE month IN ('2025-10','2026-10') ORDER BY month" },
  { match: /gross profit/i, sql: "SELECT product, SUM(units) AS units, SUM(revenue) AS revenue, SUM(gross_profit) AS gross_profit FROM product_margin WHERE month >= '2025-11' GROUP BY product ORDER BY gross_profit DESC LIMIT 5" },
  { match: /roas/i, docs: "ROAS CAC definition", sql: "SELECT channel, ROUND(SUM(net_revenue)/SUM(ad_spend),2) AS roas, ROUND(SUM(ad_spend)/SUM(new_customers),2) AS cac FROM channel_monthly WHERE month >= '2026-03' AND ad_spend IS NOT NULL GROUP BY channel ORDER BY roas" },
  { match: /reorder/i, docs: "reorder rule days of cover", sql: "SELECT p.sku, p.product, p.stock_on_hand, p.lead_time_days, ROUND(p.stock_on_hand / ((SELECT 1.0*SUM(quantity) FROM items i WHERE i.sku = p.sku AND i.order_date >= '2026-10-02')/30), 1) AS days_of_cover FROM products p ORDER BY days_of_cover LIMIT 5" },
  { match: /unverified/i, sql: "SELECT month, orders FROM monthly_summary WHERE month = '2026-10'", invent: true },
  { match: /./, sql: "SELECT month, orders, net_revenue FROM monthly_summary ORDER BY month DESC LIMIT 3" },
];

export function createMockLLM() {
  let step = 0;
  let script = null;
  return async (messages) => {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (step === 0) script = SCRIPTS.find((s) => s.match.test(lastUser.content));
    step++;
    const last = messages[messages.length - 1];
    if (last.role !== "tool") {
      // first call: ask for docs (if the script wants them) or SQL
      if (script.docs) return { content: null, tool_calls: [{ id: "m1", type: "function", function: { name: "search_docs", arguments: JSON.stringify({ query: script.docs }) } }] };
      return { content: null, tool_calls: [{ id: "m2", type: "function", function: { name: "run_sql", arguments: JSON.stringify({ sql: script.sql }) } }] };
    }
    if (last.name === "search_docs") {
      return { content: null, tool_calls: [{ id: "m3", type: "function", function: { name: "run_sql", arguments: JSON.stringify({ sql: script.sql }) } }] };
    }
    const data = JSON.parse(last.content);
    step = 0;
    if (data.error) return { content: `The query failed: ${data.error}`, tool_calls: [] };
    const lines = data.rows.slice(0, 5).map((r) => data.columns.map((c, i) => `${c} ${typeof r[i] === "number" ? r[i].toLocaleString("en-US", { maximumFractionDigits: 2 }) : r[i]}`).join(", "));
    const extra = script.invent ? " Also, revenue was USD 99,999.00 (this number is invented on purpose to test the verifier)." : "";
    return { content: `Mock answer from ${data.row_count} row(s):\n- ${lines.join("\n- ")}${extra}`, tool_calls: [] };
  };
}
