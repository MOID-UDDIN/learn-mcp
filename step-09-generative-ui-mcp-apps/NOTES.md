https://learn-mcp-step-09.moiduddin990.workers.dev/mcp

## Step 09: Generative UI with MCP Apps — Notes & Evidence

### Live Deployment & Endpoints
- **MCP Endpoint:** `https://learn-mcp-step-09.moiduddin990.workers.dev/mcp` (`401` with `WWW-Authenticate` when unauthenticated)
- **Protected Resource Metadata:** `https://learn-mcp-step-09.moiduddin990.workers.dev/.well-known/oauth-protected-resource/mcp` (`200 OK`)
- **Deployed Version ID:** `e3ece9b2-4e82-4737-aecb-4aadc5baa91e`

### Widget Bundles (`npm run build:widgets`)
Built with React 19, `@modelcontextprotocol/ext-apps` (standard APIs only), and `esbuild` into self-contained single-file HTML/JS/CSS bundles:
- `ui://stockroom/orders-table.html` (`orders-table.html`): **878.2 KB** — linked to `list_orders` (cursor pagination via `app.callServerTool`)
- `ui://stockroom/sales-chart.html` (`sales-chart.html`): **879.1 KB** — linked to `get_sales_summary` (group-by `month`/`product`/`customer` switcher + accessible table toggle)
- `ui://stockroom/order-form.html` (`order-form.html`): **880.6 KB** — linked to read-only `show_order_form` (explicit user submission to `create_order` via `app.callServerTool`)

### Verification Results
- `node scripts/check-query-org-filters.mjs`: **PASS** (all 7 business-table checks passed)
- `npm run typecheck` (`wrangler types && tsc`): **PASS**
- `npm test` (`vitest run` in Workers runtime): **5 test files passed, 71/71 tests passed**
  - `test/rls.test.ts` (22 tests)
  - `test/tenancy/isolation.test.ts` (6 tests)
  - `test/semantic-search.test.ts` (5 tests)
  - `test/tools.test.ts` (32 tests)
  - `test/widgets.test.ts` (6 tests: `ui://` resource listing/MIME/self-contained HTML, tool `_meta.ui.resourceUri` linkage, `show_order_form` tenant isolation & text fallback, `OrderForm` → `create_order` callback & cross-tenant rejection, local-only `/widget-preview` test host)

### Live Testing Accounts (Two Fictional Companies)
1. **Demo Stockroom** (`org_demo_stockroom`, shared tier `neondb`: 45 orders, 5 customers, 9 products)
   - Email: `demo-rep@stockroom.example`
2. **Atlas Cold Chain** (`org_atlas_coldchain`, enterprise tier `enterprise_tenant`: 8 orders, 4 customers, 10 products)
   - Email: `atlas-admin@atlas.example`

When connecting `https://learn-mcp-step-09.moiduddin990.workers.dev/mcp` in Claude or ChatGPT, sign in with one of the accounts above and select **Demo Stockroom** or **Atlas Cold Chain** on the OAuth consent screen.

### Live Client Testing (`claude.png` & `chatgpt.png`)
- **Claude (`claude.png`):**
  - **Demo Stockroom (`org_demo_stockroom`):** Rendered `OrdersTable` (`list_orders` with `Page 1` and `Next page` pagination), `SalesChart` (`get_sales_summary` grouped by month: `$27,860.75` across 10 months shown, with `Month`/`Product`/`Customer`/`Table view` controls), and `OrderForm` (`show_order_form` loaded with 5 customers and 9 products, explicit `Create Order` submit).
  - **Atlas Cold Chain (`org_atlas_coldchain`):** Rendered `OrdersTable` (8 orders `ORD-AT-101`..`ORD-AT-108`), `SalesChart` (`$2,342.50` across 4 months Sep–Dec 2026), and `list_orders` with `date_from: 2025-01-01, date_to: 2025-12-31` returned `0` orders — confirming Demo Stockroom's 2025 orders are inaccessible.
- **ChatGPT (`chatgpt.png`):**
  - **Demo Stockroom (`org_demo_stockroom`):** Rendered `OrdersTable` (`45` total orders, `20` displayed on page, cursor pagination verified), `OrderForm` (`5` customers, `9` products, no premature `create_order` call), and `SalesChart` (`$31,631.50` across 13 months).
  - **Atlas Cold Chain (`org_atlas_coldchain`):** Verified active org `org_atlas_coldchain` (`Admin`), rendered `OrdersTable` (8 orders `ORD-AT-101`..`ORD-AT-108`) and `SalesChart` (`$2,342.50` across 4 months), and confirmed cross-tenant `CUST-01` filter returned `0` orders and `date_from: 2025-01-01` returned `0` orders.

### Remaining Learner Checklist Items
- [x] Test prompts in **Claude** (claude.ai / Claude Desktop) and **ChatGPT** (custom MCP server)
- [x] Save `claude.png` and `chatgpt.png` screenshots in `step-09-generative-ui-mcp-apps/`
- [ ] Answer the 10 practice questions in your own words (`Practice: 1 ..., 2 ...`)
- [ ] Add your 3-line **Reflection** below
- [ ] Commit, tag `step-09-done`, and push in GitHub Desktop, then update the submission form

### Reflection
- *What I learned:* (fill in)
- *What was hard and how I got past it:* (fill in)
- *What I will learn next on my own:* (fill in)

## Reflection

I learned how MCP tools return structured data that React widgets can display inside AI clients.
Understanding differences in client widget rendering was challenging, so I compared Claude and ChatGPT behavior.
I will explore interactive MCP Apps and widget security.
