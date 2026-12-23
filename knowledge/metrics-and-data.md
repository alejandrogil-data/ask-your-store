# Metric definitions and data dictionary

## Tables available
orders: one row per order (order_id, order_date, order_hour, customer_id, customer_type, channel, financial_status, fulfillment_status, subtotal, discount_code, discount_amount, shipping, taxes, total, refunded_amount, payment_method, shipping_province, shipping_country). Shopify order #1001 is order_id 1001; customer C00007 is customer_id 7. order_items: one row per line item (order_id, sku, quantity, unit_price, line_discount, line_total). products: one row per SKU (sku, product, category, price, unit_cost, stock_on_hand, lead_time_days). ad_spend: one row per day and paid channel (date, channel, spend, impressions, clicks). monthly_expenses: one row per month and cost category (month, category, amount). Views: items (line items joined with their order and product, with month, cost and gross_profit), monthly_summary, product_margin (by sku and month), channel_monthly (by month and channel, with ad spend). The month of an order is substr(order_date, 1, 7).

## Period covered
The data covers 1 November 2024 to 31 October 2026: 24 full months. The most recent complete month is October 2026 (month = '2026-10'). Months are stored as text 'YYYY-MM'; dates as 'YYYY-MM-DD'.

## Gross sales, net revenue and refunds
Gross sales = sum of orders.total (product subtotal after discounts, plus shipping and taxes). Refunds = sum of orders.refunded_amount. Net revenue = gross sales minus refunds. An order counts in the month of its created_at date, and a refund counts in the month of the original order (the export does not record the refund date).

## Average order value (AOV)
AOV = sum of orders.total divided by the number of orders in the period. Refunded orders are included.

## Units, revenue and gross profit by product
Units = sum of quantity in the items view. Product revenue = sum of line_total (after line discounts, before shipping and taxes). Cost of goods = quantity multiplied by products.unit_cost (the cost column of the items view). Gross profit = product revenue minus cost of goods (gross_profit in the items view). Gross margin % = gross profit divided by product revenue.

## Return rate and refund rate
Refund rate (orders) = orders with financial_status = 'refunded' divided by all orders. Refund rate (money) = refunds divided by gross sales. To see the refund rate of a product, count the orders containing that SKU whose financial_status is 'refunded' and divide by all orders containing that SKU.

## Marketing: ROAS and CAC
Ad spend exists only for the paid channels: Meta Ads, Google Ads and TikTok Ads (TikTok started in March 2026). ROAS (return on ad spend) = net revenue attributed to the channel divided by the channel's ad spend in the same period. CAC (customer acquisition cost) = ad spend divided by the number of new customers (orders with customer_type = 'New') that the channel brought in the period. Email, Organic Search, Direct and Referral have no ad spend; their ROAS and CAC are not defined.

## Customers: new, returning and repeat rate
customer_type is 'New' on a customer's first order and 'Returning' afterwards. Repeat rate (orders) = returning orders divided by all orders. A customer's lifetime value = sum of total minus refunded_amount of all their orders. Cohort month = month of a customer's first order.

## Inventory: days of cover and reorder point
Daily velocity = units sold in the last 30 days of data (order_date from 2026-10-02 to 2026-10-31, counting every order whatever its financial_status: refunded units still left the warehouse) divided by 30. Days of cover = stock_on_hand divided by daily velocity. Reorder point = lead_time_days + 7 (a one-week safety buffer). Reorder now when days of cover is at or below the reorder point. Suggested order quantity = daily velocity multiplied by (lead_time_days + 30) minus stock_on_hand, rounded up, never below zero. Overstock = more than 180 days of cover.

## Net profit
Monthly net profit = net revenue minus cost of goods sold minus ad spend minus monthly_expenses for the month. The monthly_pnl view has it ready: month, orders, net_revenue, cogs, gross_profit, ad_spend, fixed_costs, net_profit. Cost of goods sold counts paid orders only (refunded orders are assumed returned to stock), the same rule the monthly report uses. monthly_expenses holds the fixed costs: Shopify plan, Shopify apps, email platform, payment processing fees, packaging, warehouse and salaries. Revenue minus ads and fixed costs without the cost of goods is not a net profit.

## Seasonality
November and December sell roughly twice the monthly average because of gifting; January and February are the slowest months. Compare a month with the same month of the previous year (year over year), not with the month before.
