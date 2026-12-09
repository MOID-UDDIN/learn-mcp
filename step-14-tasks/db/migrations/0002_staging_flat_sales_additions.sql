-- Migration 0002: staging.flat_sales additions
--
-- Adds two rows to the flat sales table:
--   1. A row for a new product PROD-09 that appears in ONLY this one order.
--      This makes the DELETE anomaly clearly demonstrable: cancelling ORD-045
--      erases all knowledge of PROD-09 from the database.
--   2. A second line on the same order (a different product) so the order
--      itself has two lines — matching realistic order behaviour.
--
-- After this migration the total row count for org_demo_stockroom is 55.

INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_id, customer_name, customer_email,
   customer_city, product_id, product_name, product_category, unit_price, quantity)
VALUES
  -- PROD-09 appears ONLY in ORD-045 — demonstrates the delete anomaly
  ('org_demo_stockroom','ORD-045','2025-12-30','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk',
   'Peshawar','PROD-09','Brown Basmati Rice 25kg','Grains',45.00,15),
  -- A second line on the same order so ORD-045 is a realistic multi-line order
  ('org_demo_stockroom','ORD-045','2025-12-30','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk',
   'Peshawar','PROD-06','Chickpea Lentils 5kg','Pulses',9.80,20);
