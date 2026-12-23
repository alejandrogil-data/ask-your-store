"""Dump the demo database back to CSV exports with the Shopify-style column names
that scripts/build_db.py expects (the inverse of build_db.py; emails are placeholders and
the order timestamp keeps only the hour).

Usage: python scripts/export_csv.py [public/data/store.sqlite.gz] [examples/exports]
"""
import csv
import gzip
import os
import sqlite3
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "public", "data", "store.sqlite.gz")
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "examples", "exports")


def open_db(path):
    if path.endswith(".gz"):
        tmp = tempfile.NamedTemporaryFile(suffix=".sqlite", delete=False)
        with gzip.open(path, "rb") as f:
            tmp.write(f.read())
        tmp.close()
        path = tmp.name
    return sqlite3.connect(path)


def dump(con, query, header, name, transform=lambda r: r):
    rows = con.execute(query).fetchall()
    with open(os.path.join(OUT, name), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        for r in rows:
            w.writerow(transform(r))
    print("wrote", name, len(rows), "rows")


def main():
    os.makedirs(OUT, exist_ok=True)
    con = open_db(SRC)
    dump(con, "SELECT sku, product, category, price, unit_cost, stock_on_hand, lead_time_days FROM products ORDER BY rowid",
         ["SKU", "Product", "Category", "Price", "Unit Cost", "Stock On Hand", "Lead Time Days", "Currency"], "products.csv",
         lambda r: list(r) + ["USD"])
    dump(con, """SELECT order_id, order_date, order_hour, customer_id, customer_type, channel, financial_status, fulfillment_status,
                        subtotal, discount_code, discount_amount, shipping, taxes, total, refunded_amount, payment_method,
                        shipping_province, shipping_country FROM orders ORDER BY order_id""",
         ["Name", "Created at", "Customer ID", "Email", "Customer Type", "Channel", "Financial Status", "Fulfillment Status",
          "Currency", "Subtotal", "Discount Code", "Discount Amount", "Shipping", "Taxes", "Total", "Refunded Amount",
          "Payment Method", "Shipping Province", "Shipping Country", "Source"], "orders.csv",
         lambda r: [f"#{r[0]}", f"{r[1]} {r[2]:02d}:00:00", f"C{r[3]:05d}", f"customer{r[3]:05d}@example.com", r[4], r[5], r[6], r[7],
                    "USD", r[8], r[9] or "", r[10], r[11], r[12], r[13], r[14], r[15] or "", r[16] or "", r[17] or "", "web"])
    dump(con, """SELECT i.order_id, o.order_date, i.sku, p.product, i.quantity, i.unit_price, i.line_discount, i.line_total
                 FROM order_items i JOIN orders o ON o.order_id = i.order_id JOIN products p ON p.sku = i.sku ORDER BY i.rowid""",
         ["Name", "Created at", "Lineitem sku", "Lineitem name", "Lineitem quantity", "Lineitem price", "Lineitem discount", "Lineitem total"],
         "order_items.csv", lambda r: [f"#{r[0]}", *r[1:]])
    dump(con, "SELECT date, channel, spend, impressions, clicks FROM ad_spend ORDER BY rowid",
         ["Date", "Channel", "Spend", "Impressions", "Clicks", "Currency"], "ad_spend.csv", lambda r: list(r) + ["USD"])
    dump(con, "SELECT month, category, amount FROM monthly_expenses ORDER BY rowid",
         ["Month", "Category", "Amount"], "monthly_expenses.csv")


if __name__ == "__main__":
    main()
