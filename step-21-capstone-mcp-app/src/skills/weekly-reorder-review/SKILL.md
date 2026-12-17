---
name: weekly-reorder-review
description: Run a structured weekly stock check, identify low-stock SKUs, apply the company's reorder playbook, and propose purchase orders.
---

# Weekly Reorder Review

Follow these steps when a stockroom worker or manager asks for a weekly reorder review or asks what to restock:

1. **Load company rules first:** Check the `company-playbook` skill (or call `get_reorder_playbook` if Skills over MCP is unavailable) to read the company's reorder rules, approval thresholds, and supplier notes.
2. **Inspect current stock:** Call `list_stock` with `low_stock_only: true` to find all SKUs at or below their `reorder_point`. Also check `list_purchase_orders` with `status: "submitted"` so you do not double-order items already in transit.
3. **Group by preferred supplier:** Group low-stock SKUs by `preferred_supplier_id`, calculate suggested reorder quantities (defaulting to `2 * reorder_point - stock_on_hand` unless the company playbook specifies otherwise), and estimate total order cost.
4. **Draft or propose:**
   - If the user wants to build an order step by step, use `add_to_po_draft` (Durable Object draft) or `show_reorder_form` so they can review and adjust quantities in the UI.
   - Never call `create_purchase_order` or `submit_po_draft` without explicit user confirmation.
5. **Explain clearly:** Present a concise summary table of SKUs, current stock, incoming POs, suggested quantities, and whether manager approval is required under the company's playbook.
