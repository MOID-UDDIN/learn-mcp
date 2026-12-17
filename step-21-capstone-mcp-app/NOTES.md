Production MCP URL (deployed and smoke-verified): https://learn-mcp-step-21.moiduddin32.workers.dev/mcp

Staging MCP URL (deployed and smoke-verified): https://learn-mcp-step-21-staging.moiduddin32.workers.dev/mcp

# Step 21: Capstone — Stockroom Inventory

## 1. Architecture Overview

Stockroom Inventory is a multi-tenant remote MCP App built on Cloudflare Workers, Better Auth (D1), Neon Postgres (Hyperdrive + `FORCE ROW LEVEL SECURITY`), React MCP Apps widgets, Durable Objects (`UserState`), and Skills over MCP (`io.modelcontextprotocol/skills` with a plain-tool fallback).

```mermaid
flowchart LR
  Client["Claude / ChatGPT"] -->|OAuth 2.1 Bearer + MCP| Worker["Cloudflare Worker (learn-mcp-step-21)"]
  Worker -->|Auth & Live Membership| D1["Cloudflare D1 (AUTH_DB)"]
  Worker -->|PO Drafts & Rate Limits| DO["Durable Object (UserState: org:user)"]
  Worker -->|Transaction-Local app.tenant_id| HD["Hyperdrive"]
  HD -->|stockroom_connector + FORCE RLS| Neon["Neon Postgres (inventory.* 3NF)"]
  Worker -->|4 Self-Contained React Widgets| UI["MCP Apps UI Resources"]
  Worker -->|Skills + Fallback Tool| Skills["weekly-reorder-review & company-playbook"]
```

Module boundaries are enforced, not just documented: `ARCHITECTURE.md` states them and `scripts/check-architecture.sh` (via `scripts/check-architecture.mjs`) fails any change that crosses one — only `src/db.ts` opens transactions/sets the tenant or imports `pg` at runtime, only `src/tenant.ts` builds tenant-scoped names, secrets have single readers, widgets import only their allowed surface, and no tool input schema declares org/user identifiers.

## 2. Core & Extra Decisions (Judgment & Cost Justification)

### Core Rows Implemented
- **Remote server & tool design:** 20 Zod-validated tools for products, stock movements, suppliers, purchase orders, drafts, playbooks, and company governance, with MCP annotations and sanitized recoverable errors.
- **Sign-in & multi-tenancy:** Better Auth + D1 organization plugin (`staff`/`member` and `manager`/`admin` roles), strict `aud`/`exp` checks, live `verifyUserOrgMembership`, and `FORCE ROW LEVEL SECURITY` + explicit `WHERE org_id = $1` across all 6 `inventory.*` tables. Manager-only tools are denied twice: by the `/mcp` scope/role policy gate and again inside each handler.
- **3NF Business Data:** `inventory.suppliers`, `inventory.products`, `inventory.stock_movements`, `inventory.purchase_orders`, `inventory.purchase_order_items`, and `inventory.company_playbooks` with composite `(org_id, ...)` foreign keys.
- **Screens in chat (MCP Apps):** `stock-table`, `reorder-form`, `po-card`, and `inventory-dashboard` bundled into self-contained single-file HTML (`dist/widgets/` and `src/widgets/generated/`). All four widgets read their payload from the tool's structured content through the shared `useMcpApp` hook, send model-context follow-ups, and complete the server's two-call ORDER/CANCEL confirmations themselves.
- **Security, testing & pricing:** `SECURITY.md` threat model with a mapped test for each risk, unit + Workers-runtime integration tests (including cross-tenant isolation and confirmation replay-blocking), a 25-prompt eval set (`evals/inventory-evals.json`) with an offline-validating runner, structured logs and traces, and pricing in `CLIENT.md`.
- **Production readiness:** `cloudflare.config.ts` defines isolated dev/staging/production targets (`learn-mcp-step-21`, `learn-mcp-step-21-staging`), `release-bindings.json` + `scripts/check-release-resources.mjs` gate deploys on distinct provisioned IDs, `RELEASE.md` holds the release and rollback checklist, and `ci/step-21-ci.yml` (with `ci/README.md`) is the CI workflow to copy into the fork's `.github/workflows/`.

### Extras Chosen (2)
1. **Consistent per-user state — Durable Objects (`UserState`)**
   - *Client need:* Warehouse clerks build purchase orders across multiple chat messages while checking stock and supplier lead times; drafts must survive stateless Worker restarts, and write tools need per-user rate limiting (20/min).
   - *Why simpler isn't enough:* Worker memory is lost between requests, and Workers KV is eventually consistent (concurrent additions could overwrite each other).
   - *Running cost:* ~$0.15/M requests + minimal SQLite storage (~$0.05/company/month).
   - *Fallback:* Standard MCP tools (`add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft`) work identically in both Claude and ChatGPT.
2. **Know-how — Skills over MCP (`weekly-reorder-review` + `company-playbook`)**
   - *Client need:* Each company has its own reorder rules and manager approval thresholds, and staff need a repeatable weekly stock-check workflow.
   - *Why simpler isn't enough:* Hardcoding rules in tool descriptions cannot adapt per company, and stuffing playbooks into every tool response wastes context tokens.
   - *Running cost:* $0 extra infrastructure (served from the existing `inventory.company_playbooks` table in Neon with `cacheScope: "private"`).
   - *Fallback:* `get_reorder_playbook` returns the exact same quoted company playbook Markdown for clients that do not yet support `io.modelcontextprotocol/skills`.

### Extras Omitted (1-Line Justifications)
- **Resources & prompts:** Stock data and reorder workflows are already covered cleanly by `list_stock`, `show_reorder_form`, and the `weekly-reorder-review` skill.
- **Company sign-in (SSO):** Pilot small distributors use email/password sign-in; enterprise SAML/OIDC is deferred until requested.
- **Enterprise tier (dedicated Neon DB):** Shared tables with `FORCE ROW LEVEL SECURITY` isolate pilot tenants at a fraction of the cost.
- **Search by meaning (pgvector):** Inventory lookups are exact SKU/name/category queries; no unstructured policy corpus exists yet.
- **Workers KV caching:** Stock levels and POs must be strongly consistent; Neon queries are fast enough without stale KV reads (the Step 21 Worker binds no KV namespace at all).
- **Background work (Queues):** Pilot catalog (< 200 SKUs) does not require async CSV bulk imports yet.
- **Workflows, Tasks, Events:** PO submission and receiving are synchronous single-step transactions; multi-day approval workflows and webhooks are not needed in Phase 1.
- **Self-serve Stripe billing & Directory listing:** Pilot companies are onboarded and invoiced directly by Stockroom.

## 3. Setup Steps for a New Client / Environment

Local (disposable, loopback-only):
1. `cd step-21-capstone-mcp-app && npm install`
2. `npm run db:local-setup` — creates the `step21-postgres` Docker container bound strictly to `127.0.0.1:55423`, the `stockroom_inventory` database, and git-ignored `.env.neon` / `.dev.vars` with freshly generated local-only secrets (values are never printed or committed). Only re-run with `--reset`.
3. `npm run db:migrate && npm run db:seed` — applies `0001_inventory_schema`, `0002_rls_and_connector_role` (FORCE RLS + least-privilege `stockroom_connector`) and `0003_non_superuser_owner` (non-superuser `stockroom_owner` so FORCE RLS genuinely binds owner connections in tests), then seeds two sample companies.
4. `npm run dev` for the local Worker, `npm test` for the full suite.

Remote (only after explicit approval, per RELEASE.md):
5. Provision isolated Step 21 D1 databases, Neon branches and Hyperdrive configs (query caching off); fill `release-bindings.json` (D1 UUIDs, 32-hex Hyperdrive IDs) and confirm `npm run check:release` passes. Run Hyperdrive creation commands yourself in your own terminal since they carry database passwords.
6. Apply D1 auth migrations remotely and Neon migrations per target (`TARGET_ENV=staging|prod`) using owner URLs kept in git-ignored env files; set Worker secrets (`BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`) with `npx cf workers secrets update`. Seed staging with `TARGET_ENV=staging npm run db:seed`. For production, blanket seeding is prohibited; only the dedicated demo tenants (`org_demo_stockroom`, `org_acme_retail`) may be provisioned idempotently via `ALLOW_PROD_DEMO_SEED=1 DEMO_PASSWORD=... node scripts/provision-prod-demo.mjs` (which preserves all customer data and creates the Better Auth demo manager account via `/api/auth/sign-up/email`).
7. `npm run deploy:staging`, run the RELEASE.md smoke list and the client eval passes, then `npm run deploy:production`.

## 4. Three-Minute Demo Script

1. **0:00–0:45 (Sign-in & KPIs):** Connect Stockroom Inventory in Claude/ChatGPT, pick company, ask *"Show me the inventory KPI dashboard"* → `inventory-dashboard` widget appears.
2. **0:45–1:30 (Low-Stock & Skills):** Ask *"Run our weekly reorder review"* → `weekly-reorder-review` + `company-playbook` (or `get_reorder_playbook` fallback) + `list_stock(low_stock_only=true)` renders `stock-table`.
3. **1:30–2:15 (Multi-Turn DO Draft & Submit):** Build a PO across two turns (`add_to_po_draft`), inspect with `view_po_draft`, submit (`submit_po_draft` with SUBMIT confirmation) → `po-card` renders with the post-submit status.
4. **2:15–3:00 (Receiving & Isolation):** Manager clicks **Mark Received** (`receive_purchase_order`), stock updates atomically and the card shows `received`; switch to Company B to show zero cross-tenant leakage.

## 5. Verification Status (what actually ran)

Verified locally on this machine (all commands executed and passing):
- `npm run typecheck` — passes (`cf workers types --mode dev && tsc`).
- `npm run build:widgets` — builds all four self-contained widgets (~895 KB each).
- `npm run test:unit` — 2 files / 8 tests passed.
- `npm run evals -- --validate` — validates all 25 eval prompts offline (staff 18, manager 7; 13 screen expectations; 18 distinct expected tools; expected tools cross-checked against the registered tool policy and expected screens against the registered `ui://` resources). No API requests made.
- `node scripts/check-query-org-filters.mjs` — every `inventory.*` query in the three data-access files carries an explicit `org_id` filter.
- `npm run check:architecture` — all six ARCHITECTURE.md boundary rules pass.
- `node scripts/check-release-resources.mjs` — fails by design right now with "Invalid or missing staging d1 binding ID": `release-bindings.json` still holds empty placeholders because no remote resource has been provisioned (no deploy has been approved or attempted). This is the intended pre-deploy gate, not a defect.
- `npm run db:migrate` / `npm run db:seed` — all three migrations applied and two companies seeded against the disposable loopback Postgres container (`step21-postgres`, 127.0.0.1:55423).
- `npm test` — full integration suite green: 6 files / 12 tests (core tool lifecycle incl. receive/cancel post-update status and draft-preservation-on-failure, RLS under FORCE with a non-superuser owner, cross-tenant isolation, security incl. confirmation replay blocking, skills fallback, widget resource/tool `_meta` linkage) plus the isolated Durable Object run: 1 file / 3 tests.

Two integration defects were found and fixed during this pass rather than papered over: the test requests originally omitted the Host header, protocol header and per-request `_meta` envelope the 2026-07-28 stateless transport requires (fixed in the shared test helper, mirroring step 20's request shape), and the RLS test originally connected as the Postgres superuser, which bypasses even FORCE RLS (fixed with migration `0003` and the non-superuser `stockroom_owner` role).

Not yet verified / manual (do not treat as done):
- Production is deployed and transport-verified (see the verified section below), but authenticated client passes have not run: OAuth sign-in in Claude/ChatGPT, tools/list with a live access token, and widget rendering in each client remain to be captured by me.
- The 25-prompt evaluation has not been run in Claude or ChatGPT, and `npm run evals -- --choice|--live` has not been run (paid Anthropic API usage; requires explicit approval plus `EVAL_*` values in `.dev.vars`).
- `claude.png` / `chatgpt.png` screenshots, the demo video link and the project defence link are still pending.

## 5b. Remote deployment verification (what actually ran)

- Cloudflare account verified before any operation: the intended account only (email and account ID confirmed through `cf auth whoami`); Step 20's D1 database, Worker and Hyperdrive configs were listed read-only and left untouched.
- Provisioned isolated free-tier Step 21 resources: staging D1 `learn-mcp-step-21-staging-auth`, production D1 `learn-mcp-step-21-auth`, Hyperdrive `learn-mcp-step-21-staging-shared` and `learn-mcp-step-21-shared` (query caching disabled on both), Workers `learn-mcp-step-21-staging` and `learn-mcp-step-21`, and Neon project `learn-mcp-step-21` with `staging` and `production` branches (owner passwords reset and used only from the git-ignored `.env.step21.remote`; connector and owner role passwords generated locally; Worker secrets generated locally into `secrets.staging.json` / `secrets.production.json` and uploaded with each deploy — no secret value was printed or committed).
- `release-bindings.json` now holds the four real resource IDs, and `npm run check:release` passes.
- Neon migrations: all three inventory migrations applied to both the staging and production branches (`TARGET_ENV=staging|prod npm run db:migrate`); the staging branch is seeded with the two sample companies, and the production branch has the two dedicated demo tenants (`org_demo_stockroom` and `org_acme_retail`) idempotently provisioned via `scripts/provision-prod-demo.mjs` (`ALLOW_PROD_DEMO_SEED=1`), preserving all customer data.
- D1 migrations: both auth migration files applied to the staging and production D1 databases (`cf d1 migrations apply <id> --dir migrations`); `cf d1 migrations list` reports zero unapplied migrations on each. Production D1 holds the Better Auth demo manager account (`demo@stockroom.example`) linked as `owner` to both `org_demo_stockroom` ("Stockroom Demo (Main)") and `org_acme_retail` ("Acme Retail Demo").
- Staging deploy succeeded (Worker version `8724c63a-a85c-4486-a613-50050abffbb6`) and production deploy succeeded (latest Worker version `aa15650a-668c-48cf-a332-3f72e569ffc9`).
- Live transport and authenticated MCP verification passed on production (`https://learn-mcp-step-21.moiduddin32.workers.dev/mcp`): Better Auth sign-in, OAuth 2.1 PKCE + `/select-org` + `/consent-submit` for both `org_demo_stockroom` and `org_acme_retail`, `tools/list` (20 tools), company-scoped `list_stock` (`SR-*` vs. `AC-*`), `list_suppliers`, `list_purchase_orders`, cross-tenant `get_purchase_order` isolation (`"not found"`), `get_reorder_playbook` for both companies, and `show_reorder_form` + `ui://stockroom/reorder-form.html` widget resource.
- CI workflow installed at the fork root as `.github/workflows/step-21.yml` (copy of `ci/step-21-ci.yml`; unrelated step-08/17/18 workflows preserved).

## Project Defence Video

YouTube URL: https://youtu.be/t71bydAxcXg

The video demonstrates the Step 21 Stockroom Inventory MCP project using ChatGPT and Claude.

### Production Testing Screenshots

**Claude — Production MCP Testing**

![Claude — Production MCP Testing](claude.png)

**ChatGPT — Production MCP Testing**

![ChatGPT — Production MCP Testing](chatgpt.png)

## 6. Pricing & Service Positioning

- **Monthly SaaS Price:** **$49/month per company** (~$2.00/month COGS on Cloudflare + Neon).
- **Sell the work, not the software:** I would sell an **Automated Weekly Reorder & PO Desk** first to small hardware and packaging distributors (10–50 employees) who currently lose hours reconciling spreadsheets and chasing suppliers. Instead of charging for seats or software access, I would charge **$250/month per warehouse for guaranteed weekly stock-check + supplier-ready PO preparation** (or $15 per completed & reconciled purchase order cycle), so the client pays directly for eliminated stockouts and saved manager time.

## 7. Reflection

I learned how to design and build a complete multi-tenant MCP App from a client brief using only the core stack and the two extras that solve real stockroom problems.
The hardest part was keeping Skills over MCP, Durable Object drafts, and four React widgets aligned with strict tenant isolation and TypeScript types, which I got past by sharing Zod contracts and verifying each layer incrementally.
Next, I will deploy `learn-mcp-step-21`, run the 25-prompt evaluation across Claude and ChatGPT, and record the client demo and project defence.

Practice: 1 B, 2 C, 3 A, 4 D, 5 A, 6 B, 7 C, 8 D, 9 D, 10 A, 11 B, 12 A, 13 D, 14 C, 15 B
