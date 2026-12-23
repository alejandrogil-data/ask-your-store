"""Build public/data/store.sqlite and public/data/docs.json from the demo exports.

Usage:  python scripts/build_db.py [path/to/csv/folder]

The CSV folder must contain orders.csv, order_items.csv, products.csv,
ad_spend.csv and monthly_expenses.csv (the Ember & Oak demo exports).
Customer emails are not copied into the database.
"""
import csv
import json
import os
import sqlite3
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "examples", "exports")
OUT_DB = os.path.join(ROOT, "public", "data", "store.sqlite")
OUT_DOCS = os.path.join(ROOT, "public", "data", "docs.json")
DOCS_DIR = os.path.join(ROOT, "knowledge")


def read_csv(name):
    with open(os.path.join(SRC, name), newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def build_db():
    os.makedirs(os.path.dirname(OUT_DB), exist_ok=True)
    if os.path.exists(OUT_DB):
        os.remove(OUT_DB)
    con = sqlite3.connect(OUT_DB)
    cur = con.cursor()
    cur.execute("PRAGMA page_size=1024")

    cur.execute(
        """CREATE TABLE products (
            sku TEXT PRIMARY KEY,
            product TEXT NOT NULL,
            category TEXT NOT NULL,
            price REAL NOT NULL,
            unit_cost REAL NOT NULL,
            stock_on_hand INTEGER NOT NULL,
            lead_time_days INTEGER NOT NULL
        )"""
    )
    for r in read_csv("products.csv"):
        cur.execute(
            "INSERT INTO products VALUES (?,?,?,?,?,?,?)",
            (r["SKU"], r["Product"], r["Category"], num(r["Price"]), num(r["Unit Cost"]),
             int(r["Stock On Hand"]), int(r["Lead Time Days"])),
        )

    # Compact storage: integer ids (Shopify's '#1001' -> 1001, 'C00007' -> 7), the date as text,
    # the hour as a small integer. Views below add the derived columns (month, product name...).
    cur.execute(
        """CREATE TABLE orders (
            order_id INTEGER PRIMARY KEY,   -- Shopify order #1001 is order_id 1001
            order_date TEXT NOT NULL,       -- 'YYYY-MM-DD'
            order_hour INTEGER NOT NULL,    -- 0-23
            customer_id INTEGER NOT NULL,   -- customer C00007 is customer_id 7
            customer_type TEXT NOT NULL,    -- 'New' or 'Returning'
            channel TEXT NOT NULL,          -- marketing channel that brought the order
            financial_status TEXT NOT NULL, -- 'paid' or 'refunded'
            fulfillment_status TEXT NOT NULL,
            subtotal REAL NOT NULL,
            discount_code TEXT,
            discount_amount REAL NOT NULL,
            shipping REAL NOT NULL,
            taxes REAL NOT NULL,
            total REAL NOT NULL,
            refunded_amount REAL NOT NULL,
            payment_method TEXT,
            shipping_province TEXT,
            shipping_country TEXT
        )"""
    )
    for r in read_csv("orders.csv"):
        created = r["Created at"]
        cur.execute(
            "INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                int(r["Name"].lstrip("#")), created[:10], int(created[11:13]), int(r["Customer ID"].lstrip("C")),
                r["Customer Type"], r["Channel"], r["Financial Status"], r["Fulfillment Status"], num(r["Subtotal"]),
                r["Discount Code"] or None, num(r["Discount Amount"]), num(r["Shipping"]), num(r["Taxes"]),
                num(r["Total"]), num(r["Refunded Amount"]), r["Payment Method"] or None,
                r["Shipping Province"] or None, r["Shipping Country"] or None,
            ),
        )

    cur.execute(
        """CREATE TABLE order_items (
            order_id INTEGER NOT NULL REFERENCES orders(order_id),
            sku TEXT NOT NULL REFERENCES products(sku),
            quantity INTEGER NOT NULL,
            unit_price REAL NOT NULL,
            line_discount REAL NOT NULL,
            line_total REAL NOT NULL
        )"""
    )
    for r in read_csv("order_items.csv"):
        cur.execute(
            "INSERT INTO order_items VALUES (?,?,?,?,?,?)",
            (int(r["Name"].lstrip("#")), r["Lineitem sku"], int(r["Lineitem quantity"]),
             num(r["Lineitem price"]), num(r["Lineitem discount"]), num(r["Lineitem total"])),
        )

    cur.execute(
        """CREATE TABLE ad_spend (
            date TEXT NOT NULL,
            channel TEXT NOT NULL,
            spend REAL NOT NULL,
            impressions INTEGER NOT NULL,
            clicks INTEGER NOT NULL
        )"""
    )
    for r in read_csv("ad_spend.csv"):
        cur.execute(
            "INSERT INTO ad_spend VALUES (?,?,?,?,?)",
            (r["Date"], r["Channel"], num(r["Spend"]), int(r["Impressions"]), int(r["Clicks"])),
        )

    cur.execute(
        """CREATE TABLE monthly_expenses (
            month TEXT NOT NULL,
            category TEXT NOT NULL,
            amount REAL NOT NULL
        )"""
    )
    for r in read_csv("monthly_expenses.csv"):
        cur.execute("INSERT INTO monthly_expenses VALUES (?,?,?)", (r["Month"], r["Category"], num(r["Amount"])))

    # No indexes on purpose: the whole database lives in the browser's memory and the tables are
    # small, so indexes would only make the download bigger. Views make the common questions easy.
    cur.execute(
        """CREATE VIEW items AS
        SELECT i.order_id, o.order_date, substr(o.order_date, 1, 7) AS month, o.channel, o.customer_id, o.customer_type,
               o.financial_status, i.sku, p.product, p.category, i.quantity, i.unit_price, i.line_discount, i.line_total,
               p.unit_cost, ROUND(i.quantity * p.unit_cost, 2) AS cost,
               ROUND(i.line_total - i.quantity * p.unit_cost, 2) AS gross_profit
        FROM order_items i JOIN orders o ON o.order_id = i.order_id JOIN products p ON p.sku = i.sku"""
    )
    cur.execute(
        """CREATE VIEW monthly_summary AS
        SELECT substr(o.order_date, 1, 7) AS month,
               COUNT(*)                                   AS orders,
               ROUND(SUM(o.total), 2)                     AS gross_sales,
               ROUND(SUM(o.refunded_amount), 2)           AS refunds,
               ROUND(SUM(o.total - o.refunded_amount), 2) AS net_revenue,
               ROUND(AVG(o.total), 2)                     AS avg_order_value,
               SUM(CASE WHEN o.customer_type = 'Returning' THEN 1 ELSE 0 END) AS returning_orders,
               SUM(CASE WHEN o.customer_type = 'New' THEN 1 ELSE 0 END)       AS new_customers
        FROM orders o GROUP BY 1"""
    )
    cur.execute(
        """CREATE VIEW product_margin AS
        SELECT sku, product, category, month,
               SUM(quantity)             AS units,
               ROUND(SUM(line_total), 2) AS revenue,
               ROUND(SUM(cost), 2)       AS cost,
               ROUND(SUM(line_total) - SUM(cost), 2) AS gross_profit
        FROM items GROUP BY sku, month"""
    )
    cur.execute(
        """CREATE VIEW channel_monthly AS
        SELECT substr(o.order_date, 1, 7) AS month, o.channel,
               COUNT(*)                                   AS orders,
               ROUND(SUM(o.total - o.refunded_amount), 2) AS net_revenue,
               SUM(CASE WHEN o.customer_type = 'New' THEN 1 ELSE 0 END) AS new_customers,
               (SELECT ROUND(SUM(a.spend), 2) FROM ad_spend a
                 WHERE substr(a.date, 1, 7) = substr(o.order_date, 1, 7) AND a.channel = o.channel) AS ad_spend
        FROM orders o GROUP BY 1, 2"""
    )
    con.execute(
        """CREATE VIEW monthly_pnl AS
SELECT ms.month, ms.orders, ms.net_revenue,
       COALESCE(c.cogs, 0) AS cogs,
       ROUND(ms.net_revenue - COALESCE(c.cogs, 0), 2) AS gross_profit,
       COALESCE(a.ad_spend, 0) AS ad_spend,
       COALESCE(f.fixed_costs, 0) AS fixed_costs,
       ROUND(ms.net_revenue - COALESCE(c.cogs, 0) - COALESCE(a.ad_spend, 0) - COALESCE(f.fixed_costs, 0), 2) AS net_profit
FROM monthly_summary ms
LEFT JOIN (SELECT month, ROUND(SUM(cost), 2) AS cogs FROM items WHERE financial_status = 'paid' GROUP BY month) c ON c.month = ms.month
LEFT JOIN (SELECT substr(date, 1, 7) AS month, ROUND(SUM(spend), 2) AS ad_spend FROM ad_spend GROUP BY 1) a ON a.month = ms.month
LEFT JOIN (SELECT month, ROUND(SUM(amount), 2) AS fixed_costs FROM monthly_expenses GROUP BY month) f ON f.month = ms.month"""
    )
    con.commit()
    con.execute("VACUUM")
    con.close()
    print("wrote", OUT_DB, os.path.getsize(OUT_DB), "bytes")
    # Gzipped copy: the page downloads this one and inflates it in the browser.
    import gzip, shutil
    with open(OUT_DB, "rb") as src, gzip.open(OUT_DB + ".gz", "wb", compresslevel=9) as dst:
        shutil.copyfileobj(src, dst)
    print("wrote", OUT_DB + ".gz", os.path.getsize(OUT_DB + ".gz"), "bytes")
    # JSON-wrapped base64 of the gzip: fallback for hosts that refuse binary files.
    import base64
    with open(OUT_DB + ".gz", "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")
    with open(os.path.join(os.path.dirname(OUT_DB), "store.json"), "w") as f:
        json.dump({"format": "sqlite+gzip+base64", "b64": b64}, f)
    print("wrote store.json", len(b64), "chars")


def build_docs():
    docs = []
    for name in sorted(os.listdir(DOCS_DIR)):
        if not name.endswith(".md"):
            continue
        with open(os.path.join(DOCS_DIR, name), encoding="utf-8") as f:
            text = f.read()
        # Split on H2 headings so each chunk is one topic.
        title = name[:-3].replace("-", " ")
        chunks = []
        current_heading, buf = None, []
        for line in text.splitlines():
            if line.startswith("## "):
                if buf and "".join(buf).strip():
                    chunks.append((current_heading, "\n".join(buf).strip()))
                current_heading, buf = line[3:].strip(), []
            elif line.startswith("# "):
                title = line[2:].strip()
            else:
                buf.append(line)
        if buf and "".join(buf).strip():
            chunks.append((current_heading, "\n".join(buf).strip()))
        for i, (heading, body) in enumerate(chunks):
            docs.append({"id": f"{name[:-3]}#{i}", "doc": title, "section": heading or title, "text": body})
    with open(OUT_DOCS, "w", encoding="utf-8") as f:
        json.dump(docs, f, ensure_ascii=False, indent=1)
    print("wrote", OUT_DOCS, len(docs), "chunks")


if __name__ == "__main__":
    build_db()
    build_docs()
