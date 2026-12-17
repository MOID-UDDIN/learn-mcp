# Client Handover — Stockroom Inventory

> **Client:** Stockroom (Small Distributors & Retailers Pilot — Hardware & Packaging Supply)
> **Product:** Stockroom Inventory (Remote MCP App on Cloudflare Workers + Neon Postgres)

## 1. Discovery Notes (30-Minute Stakeholder Interview)

- **Current workflow:** Warehouse staff check stock levels in spreadsheets and text the store manager when boxes or fasteners look low. Purchase orders are typed manually into email, and incoming deliveries are often reconciled days later.
- **Top pain points:**
  1. Stockouts on fast-moving SKUs (`SR-M8-100`, `SR-BOX-MD`) because reorder points aren't surfaced proactively.
  2. Half-built purchase orders get lost when a clerk is interrupted mid-shift.
  3. Managers lack a quick view of open PO spend vs. current stock valuation without exporting CSVs.
- **Tools already used:** Staff and managers already use **Claude** and **ChatGPT** daily; they do not want another web dashboard to log into.

## 2. One-Page Proposal

### In Scope
- **Multi-tenant remote MCP server** (`learn-mcp-step-21`) with OAuth 2.1 company sign-in and `staff` / `manager` roles.
- **Normalized 3NF Neon Postgres schema** (`products`, `suppliers`, `stock_movements`, `purchase_orders`, `purchase_order_items`, `company_playbooks`) with `FORCE ROW LEVEL SECURITY`.
- **4 intent-driven React widgets:** Stock Table, Reorder Form, Purchase-Order Card, and Inventory KPI Dashboard.
- **Persistent multi-turn PO drafts & per-user rate limits** via Cloudflare Durable Objects (`UserState`).
- **Weekly Reorder Review & Company Playbook** via Skills over MCP + `get_reorder_playbook` plain-tool fallback.
- **Human-in-the-loop confirmations** (`ORDER`, `CANCEL`, `SUBMIT`, `REMOVE`) and role enforcement.

### Out of Scope (Phase 1)
- Company SAML/OIDC SSO (deferred until an enterprise distributor requires it).
- Dedicated per-tenant Neon databases (shared tables with `FORCE RLS` meet current pilot needs).
- Automated CSV bulk imports via Queues or multi-day approval Workflows (manual PO entry + manager `receive_purchase_order` is sufficient for < 200 SKUs).
- Self-serve Stripe checkout (Stockroom invoices pilot customers directly).

## 3. Pricing & Underlying Infrastructure Costs

- **Suggested Monthly Price:** **$49 / company / month** (includes up to 10 staff seats, unlimited stock checks, and 500 POs/month).
- **Estimated Monthly Infrastructure Cost (per active company at ~5,000 tool calls/mo):**
  - **Cloudflare Workers + Durable Objects + D1:** ~$0.15–$0.50/mo amortized on Workers Paid ($5/mo base covers up to 10M requests).
  - **Neon Postgres (Launch/Scale shared cluster):** ~$0.50–$1.50/mo amortized across shared-table tenants.
  - **Total COGS per company:** **~$2.00/mo** → **~95% gross margin** at $49/mo.

## 4. Live Demo Feedback

- *Status:* Pending live client demo walkthrough after deployment to Cloudflare Workers.
- *Planned focus:* Verify intent-based switching between Stock Table, Reorder Form, Purchase-Order Card, and KPI Dashboard in Claude and ChatGPT.

## 5. Client Acceptance Tests

| # | Acceptance Criterion (in client's words) | Expected Outcome | Status |
| --- | --- | --- | --- |
| 1 | "Show me everything that's low right now in a table I can filter." | `list_stock(low_stock_only=true)` renders Stock Table with low-stock badges. | Pending live test |
| 2 | "Let a clerk start a PO, get interrupted, and finish it 10 minutes later." | `add_to_po_draft` persists in `UserState` DO; `view_po_draft` + `submit_po_draft` completes it. | Pending live test |
| 3 | "Never let a clerk mark a delivery received or cancel a PO without manager role + confirmation." | `receive_purchase_order` / `cancel_purchase_order` return 403 for staff; `CANCEL` confirmation required. | Verified in automated tests (`security.test.ts`) |
| 4 | "Make sure Company A can never see Company B's suppliers, SKUs, or orders." | `FORCE RLS` + explicit `org_id` filters block cross-tenant reads/writes. | Verified in automated tests (`rls.test.ts`, `isolation.test.ts`) |
| 5 | "Give the manager a 10-second view of stock value, low items, and supplier spend." | `show_inventory_dashboard` renders Inventory KPI Dashboard widget. | Pending live test |
