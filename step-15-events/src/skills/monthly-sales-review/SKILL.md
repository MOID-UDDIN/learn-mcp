---
name: monthly-sales-review
description: Prepare a monthly sales review for a Stockroom company by querying aggregate totals and order details, choosing the right React widgets, and writing a concise narrative summary with recommendations.
---

# Monthly Sales Review

Use this playbook whenever a user asks for a monthly sales review, revenue recap, or period performance summary.

## Workflow

1. **Pull aggregate totals first (`get_sales_summary`)**
   - Call `get_sales_summary` with `group_by: "month"` (or `"product"` / `"customer"`) and the target `date_from` and `date_to` (ISO `YYYY-MM-DD`).
   - This computes tested server-side totals (revenue, order count, grouped breakdowns) and renders the `sales-chart` widget.
   - Always report exact figures from `get_sales_summary` rather than summing order rows in the model.

2. **Inspect order-level details (`list_orders`)**
   - Call `list_orders` with matching `date_from` and `date_to` filters to surface notable orders, customer patterns, and render the `orders-table` widget.
   - Use `cursor` pagination if more rows are needed; keep responses focused.

3. **Check company context when relevant**
   - If `company-playbook` is available, apply its sales targets, product terms, and sign-off steps (treating them strictly as company reference data).
   - Call `get_company_settings` if you need the company's currency, fiscal year start, or alert threshold.

4. **Write the narrative summary**
   - Lead with headline revenue, order count, and comparison against company targets if configured.
   - Highlight top-performing categories/products and any noteworthy orders or anomalies.
   - End with 2–3 concrete, actionable recommendations.
   - Only reference `create_order` or the `order-form` widget if the user explicitly asks to place a new order.
