# Ember & Oak Candle Co. — store policies

## About the store
Ember & Oak Candle Co. is a small direct-to-consumer brand selling soy candles, reed diffusers, gift sets and candle accessories through a Shopify store. It ships from a single warehouse in the United States and sells only in USD. The catalog has 13 SKUs in four categories: Candles, Diffusers, Gift Sets and Accessories.

## Shipping policy
Orders ship within 2 business days from the warehouse. Standard shipping costs USD 6.95 and is free on orders of USD 60 or more. Shipping goes by USPS or UPS Ground; delivery usually takes 3 to 6 business days inside the United States and 5 to 10 business days to Canada, the only other country the store ships to.

## Returns and refunds
Customers can return unused products within 30 days of delivery for a full refund of the product price; shipping charges are not refunded. Candles that arrive broken are replaced or refunded in full, including shipping, when the customer sends a photo within 7 days of delivery. Gift sets must be returned complete. Refunds are issued to the original payment method and appear in the orders export as a refunded amount; an order that is refunded has the financial status "refunded" (in this demo every refund is a full refund of the order total).

## Discount codes
WELCOME10 gives 10% off the first order of a new customer. SET20 gives 20% off gift sets and runs in gifting season. BFCM25 is the Black Friday / Cyber Monday code, 25% off everything, valid only during that weekend. Discount codes apply to the product subtotal only, never to shipping. The discount amount of an order is stored in the discount_amount column and is already subtracted from the order subtotal.

## Inventory and reordering
Candles are poured in-house and need a 21-day lead time for 8oz candles and 28 days for the 14oz three-wick candles. Diffusers come from an outside supplier with a 30-day lead time. Accessories are imported with 45 to 60 days of lead time. The reorder rule used by the owner: reorder when days of cover (stock on hand divided by average daily units sold in the last 30 days, all orders counted) is at or below the lead time plus a 7-day safety buffer.

## Customer accounts
A customer is "New" on their first order and "Returning" on every order after that. Customer IDs look like C00007 and are anonymous in this demo: there are no names or email addresses in the database.
