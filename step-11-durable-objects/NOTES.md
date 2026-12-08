Live MCP URL: https://learn-mcp-step-11.moiduddin990.workers.dev/mcp

## Step 11: Per-User State with Durable Objects — Build & Verification Notes

### What Was Built
- **Isolated Step 11 Resources:**
  - Worker: `learn-mcp-step-11` (`https://learn-mcp-step-11.moiduddin990.workers.dev`)
  - D1: `learn-mcp-step-11-auth` (`b1eaa0b7-4dcb-47bc-b4f7-5a0c31892dc8`)
  - KV: `learn-mcp-step-11-kv` (`c0616a80716e4de38cca099ab18ff7ce`)
  - Durable Object: `USER_STATE` (`UserState`, SQLite-backed migration `v1`)
  - Neon: Isolated `step-11` project (`neondb` and `enterprise_tenant` across `dev`, `test`, `prod`), migrated (`--all-tenants`), `stockroom_connector` configured (`NOBYPASSRLS`), seeded, and embedded (`@cf/baai/bge-m3`).
  - Hyperdrive: `learn-mcp-step-11-hyperdrive` (`1ccc7c873b974a9cadbe024033b40727`, caching disabled). *Limitation:* `learn-mcp-step-11-hyperdrive-enterprise` hit the Cloudflare account limit of 10 Hyperdrive configs (`code: 2019`). Production deploys without `HYPERDRIVE_ENTERPRISE` and **fails closed** (HTTP `503` at `/mcp` and `selectHyperdriveForTenant` error) for any enterprise-tier tenant rather than routing enterprise traffic to the shared `neondb` Hyperdrive. Local `vitest` binds `HYPERDRIVE_ENTERPRISE` via Miniflare to `TEST_ENTERPRISE_DATABASE_URL` (`enterprise_tenant`) so both tenant routes remain verified.
- **`UserState` Durable Object (`src/user-state.ts`):**
  - Routed exclusively via `tenantObjectName(ctx, "user")` (`org:<orgId>:user:<userId>`) from verified OAuth/membership claims, never from tool input. `/mcp` handler stays stateless (`createMcpHandler`).
  - **Draft order tools:** `add_to_draft`, `view_draft` (read-only), `clear_draft`, `submit_draft`. `submit_draft` shares `createOrderInNeon()` with `create_order`, uses a stable `draft.orderId` (`ORD-DRAFT-...`) for idempotent retries, and clears the draft only after Neon confirms the order.
  - **Rate limiting:** Enforces 20 write-tool calls per user per 60-second sliding window across all write tools (`create_order`, `add_to_draft`, `clear_draft`, `submit_draft`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `add_policy_document`), returning a recoverable retry error with wait seconds and reset timestamp.
  - **Stale draft alarm:** `add_to_draft` schedules a 24-hour alarm (`STALE_DRAFT_TTL_MS`) that clears untouched drafts; `clear_draft` and `submit_draft` cancel it.

### Automated Verification Results
- `npm run build:widgets`: **PASS** (`orders-table.html`, `sales-chart.html`, `order-form.html`)
- `npm run typecheck` (`wrangler types && tsc`): **PASS**
- `node scripts/check-query-org-filters.mjs`: **PASS** (all 8 table checks passed)
- `npm test` (`vitest run`): **PASS** (**81 / 81** tests passed across 7 test files before the final fail-closed edit; after the fail-closed `HYPERDRIVE_ENTERPRISE` update, `test/tenancy/isolation.test.ts` (**6 / 6**) and `test/user-state.test.ts` (**6 / 6**) both passed, covering tenant isolation for `org:<orgId>:user:<userId>`, dedicated enterprise DB routing in Miniflare, fail-closed enterprise check, multi-call draft persistence, idempotent `submit_draft` retries, 25-call concurrent rate limiting [20 pass / 5 rejected], and 24-hour alarm cleanup)

### Live Client Testing Results (Claude & ChatGPT)
- **Claude (`claude.png`):**
  - Multi-message draft build (`CUST-01`, `PROD-01` x 5 + `PROD-02` x 1 = `$228.50`), `submit_draft` (`ORD-DRAFT-D910BC88DA6B`), `list_orders` verification, and post-submit empty draft check all **PASS**.
  - Rate-limit test: Claude executed 30 `clear_draft` calls **sequentially** (taking >1 minute total), so no rate-limit rejection was triggered in that session (documented honestly; concurrent 20/min enforcement is proven in `test/user-state.test.ts` and live in ChatGPT).
- **ChatGPT (`chatgpt.png`):**
  - Authenticated as `Stockroom Demo` (`org_demo_stockroom`, `admin`).
  - Multi-message draft build (`ORD-DRAFT-84009096C5A9`, `CUST-01`, `PROD-01` x 5 + `PROD-02` x 1 = `$228.50`), `view_draft` persistence, `submit_draft` (`already_submitted: false`), `list_orders` verification, and empty draft cleanup all **PASS**.
  - Rate-limit test: 21 rapid `clear_draft` calls -> **20 accepted, call 21 rejected** with exact recoverable error (*"Rate limit exceeded: you have used all 20 write-tool calls allowed per minute. Try again in 27 second(s) (at 2026-12-08T16:37:06.661Z). Retrying sooner will not succeed."*). **PASS**.
- **Screenshots:** `claude.png` (684,194 bytes) and `chatgpt.png` (1,183,975 bytes) saved in `step-11-durable-objects/`.

### Live Endpoint & Test Accounts
- `GET /.well-known/oauth-protected-resource/mcp`: **200** (canonical `https://learn-mcp-step-11.moiduddin990.workers.dev/mcp`)
- Unauthenticated `POST /mcp`: **401** with `WWW-Authenticate` Bearer challenge
- Test accounts provisioned in `learn-mcp-step-11-auth` (credentials stored locally in git-ignored `.env.test-accounts`):
  - `alice-step11@stockroom.test` (`org_demo_stockroom`, `admin`)
  - `bob-step11@atlas.test` (`org_atlas_coldchain`, `admin`)
- Cloudflare Dashboard: **Workers & Pages** → `learn-mcp-step-11` → **Bindings** / **Durable Objects** → `UserState` to inspect active objects and storage.

### Client Testing Prompts (Claude & ChatGPT)
1. **Multi-message draft order + submit:**
   - Prompt 1: *"Start a new draft order for customer `CUST-01` using `add_to_draft` with 2 units of `PROD-01`."*
   - Prompt 2: *"Add 3 more units of `PROD-01` and 1 unit of `PROD-02` to my draft order using `add_to_draft`."*
   - Prompt 3: *"Show my current draft with `view_draft`, then submit it with `submit_draft`."*
2. **Trigger the 20/min write rate limit (burst):**
   - Prompt: *"Call `add_to_draft` 22 times in a single batch for customer `CUST-01` with 1 unit of `PROD-01` each so we can verify the 20 write-calls/minute limit and its recoverable retry message."*

### Submission Checklist Status
- [x] Code in `step-11-durable-objects/` and no secrets tracked (`.dev.vars`, `.env.test-accounts` git-ignored)
- [x] Deployed to `https://learn-mcp-step-11.moiduddin990.workers.dev/mcp`
- [x] Tenant isolation verified in automated suite (`org:<orgId>:user:<userId>` + cross-tenant tests)
- [x] `NOTES.md` starts with live `/mcp` URL
- [x] Tested in Claude and ChatGPT with `claude.png` and `chatgpt.png` saved (live rate-limit rejection verified in ChatGPT and automated tests; Claude ran sequential calls >1 min)
- [ ] **Practice questions:** Add own answers (`Practice: 1 ..., 2 ...`)
- [ ] **Reflection:** Add three lines in your own words below
- [ ] Commit, tag `step-11-done`, and push in **GitHub Desktop**, then update the submission form

### Reflection
- *What I learned:* [WRITE YOUR OWN REFLECTION]
- *What was hard and how I got past it:* [WRITE YOUR OWN REFLECTION]
- *What I will learn next on my own:* [WRITE YOUR OWN REFLECTION]
