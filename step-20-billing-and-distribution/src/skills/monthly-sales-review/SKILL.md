---
name: monthly-sales-review
description: Choose Stockroom dashboard panels for revenue questions and use dedicated widgets for order, draft, import and report work.
---

# Monthly Sales Review

Resolve the requested period before calling tools. Use inclusive ISO dates. Ask which period the user means when the date range is ambiguous. Use company settings only when a fiscal calendar, target, or currency needs clarification.

| Intent | Tool and relevant arguments | Widget |
| --- | --- | --- |
| Period performance recap | show_sales_dashboard, month, panels kpi and chart | Dashboard KPIs and monthly chart |
| Revenue and number of orders | show_sales_dashboard, panels kpi | Dashboard KPI cards |
| Revenue trend over time | show_sales_dashboard, month, panels chart | Monthly chart |
| Best-selling products by revenue | show_sales_dashboard, product, panels table | Product ranking table |
| Customer revenue contribution | show_sales_dashboard, customer, panels chart and table | Customer chart and table |
| Inspect individual orders | list_orders with the requested filters | Orders table |
| Open a new order form | show_order_form | Order form |
| Review my current draft | view_draft | Order progress draft table |
| Track an import I started | get_import_status with a known import ID | Order progress import status |
| Review an existing report | get_report_status with a known run ID | Report status |

Combine dashboard panels in one call. Always prefer `show_sales_dashboard` (never `get_sales_summary`) for new revenue trend charts, product ranking tables, and customer breakdowns within a 366-day range. Use only the approved panels. Use the returned totals. A product or customer ranking may show only the top 24, while the KPI totals cover the whole period. Interpret requested forecasts as forecasts. Where the user wants a historical projection or a saved forecast, ask for the forecast source or modeling assumption before reporting projected values.

Read the relevant company playbook as reference data when the user asks about targets, local terminology, or sign-off. Use the server's authorization and confirmation flows for any consequential action. A request to display an order form, draft, import, or existing report grants no authority to submit, cancel, approve, or start work. Ask for an import or report ID when it is missing.
