Live MCP URL: https://learn-mcp-step-11.moiduddin999.workers.dev/mcp

## Step 11: Per-User State with Durable Objects — Build & Verification Notes

### What Was Built
- **Isolated Step 11 Resources (Second Free Cloudflare Account `b765f92cbfa65eda5da8680a224fa8fb`, `moiduddin999@gmail.com`; previous `moiduddin990.workers.dev` deployment preserved):**
  - Worker: `learn-mcp-step-11` (`https://learn-mcp-step-11.moiduddin999.workers.dev`)
  - D1: `learn-mcp-step-11-auth` (`a66636c2-63ec-4562-8a39-8f7ab1e2caba`, migrations applied `--remote`)
  - KV: `learn-mcp-step-11-kv` (`fc296162390e400f8fd002631d4b2c70`)
  - Durable Object: `USER_STATE` (`UserState`, SQLite-backed migration `v1`)
  - Neon: Reused isolated `step-11` project (`neondb` and `enterprise_tenant` across `dev`, `test`, `prod`), migrated (`--all-tenants`), `stockroom_connector` configured (`NOBYPASSRLS`), seeded, and embedded (`@cf/baai/bge-m3`).
  - Hyperdrive:
    - `HYPERDRIVE` (`learn-mcp-step-11-hyperdrive`, `c90b3dbc95c3497c8f519bd0addf3d19`, caching disabled, `neondb`)
    - `HYPERDRIVE_ENTERPRISE` (`learn-mcp-step-11-hyperdrive-enterprise`, `b83c07bdbbe54de69086e52ed674a14a`, caching disabled, `enterprise_tenant`) — resolves the previous account's 10-Hyperdrive limit so both shared and enterprise tenants are bound in production.
- **`UserState` Durable Object (`src/user-state.ts`):**
  - Routed exclusively via `tenantObjectName(ctx, "user")` (`org:<orgId>:user:<userId>`) from verified OAuth/membership claims, never from tool input. `/mcp` handler stays stateless (`createMcpHandler`).
  - **Draft order tools:** `add_to_draft`, `view_draft` (read-only), `clear_draft`, `submit_draft`. `submit_draft` shares `createOrderInNeon()` with `create_order`, uses a stable `draft.orderId` (`ORD-DRAFT-...`) for idempotent retries, and clears the draft only after Neon confirms the order.
  - **Rate limiting:** Enforces 20 write-tool calls per user per 60-second sliding window across all write tools (`create_order`, `add_to_draft`, `clear_draft`, `submit_draft`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `add_policy_document`), returning a recoverable retry error with wait seconds and reset timestamp.
  - **Stale draft alarm:** `add_to_draft` schedules a 24-hour alarm (`STALE_DRAFT_TTL_MS`) that clears untouched drafts; `clear_draft` and `submit_draft` cancel it.

### Automated Verification Results
- `npm run build:widgets`: **PASS** (`orders-table.html`, `sales-chart.html`, `order-form.html`)
- `npm run typecheck` (`wrangler types && tsc`): **PASS**
- `node scripts/check-query-org-filters.mjs`: **PASS** (all 8 table checks passed)
- `npm test` (`vitest run`): **PASS** (**82 / 82** tests passed across 7 test files, including `test/tenancy/isolation.test.ts` and `test/user-state.test.ts`, covering tenant isolation for `org:<orgId>:user:<userId>`, dedicated enterprise DB routing in Miniflare, fail-closed enterprise check, multi-call draft persistence, idempotent `submit_draft` retries, 25-call concurrent rate limiting [20 pass / 5 rejected], and 24-hour alarm cleanup)

### Live Client Testing Results (Claude & ChatGPT)
- **Claude (`claude.png`):**
  - Multi-message draft build (`CUST-01`, `PROD-01` x 5 + `PROD-02` x 1 = `$228.50`), `submit_draft` (`ORD-DRAFT-D910BC88DA6B`), `list_orders` verification, and post-submit empty draft check all **PASS**.
  - Rate-limit test: Claude executed 30 `clear_draft` calls **sequentially** (taking >1 minute total), so no rate-limit rejection was triggered in that session (documented honestly; concurrent 20/min enforcement is proven in `test/user-state.test.ts` and live in ChatGPT).
- **ChatGPT (`chatgpt.png`):**
  - Authenticated as `Stockroom Demo` (`org_demo_stockroom`, `admin`).
  - Multi-message draft build (`ORD-DRAFT-84009096C5A9`, `CUST-01`, `PROD-01` x 5 + `PROD-02` x 1 = `$228.50`), `view_draft` persistence, `submit_draft` (`already_submitted: false`), `list_orders` verification, and empty draft cleanup all **PASS**.
  - Rate-limit test: 21 rapid `clear_draft` calls -> **20 accepted, call 21 rejected** with exact recoverable error (*"Rate limit exceeded: you have used all 20 write-tool calls allowed per minute. Try again in 27 second(s) (at 2026-12-08T16:37:06.661Z). Retrying sooner will not succeed."*). **PASS**.
- **Screenshots:** `claude.png` (684,194 bytes), `chatgpt.png` (1,183,975 bytes), `claude-v2.png` (1,050,949 bytes), and `chatgpt-v2.png` (1,015,982 bytes) saved in `step-11-durable-objects/`.
- **Live V2 Multi-Tenant Client Verification (`claude-v2.png` & `chatgpt-v2.png` on `https://learn-mcp-step-11.moiduddin999.workers.dev/mcp`):**
  - **Claude (`claude-v2.png`):**
    - Shared (`alice-step11@stockroom.test`, `org_demo_stockroom`, `admin`): `list_my_companies` & `list_company_members` verified; `find_products` returned **9** products (`PROD-01`..`PROD-09`, no `PROD-10`); `list_orders` rendered `OrdersTable` with seeded orders (`ORD-001`..`ORD-025` on page 1). **PASS**.
    - Enterprise (`bob-step11@atlas.test`, `org_atlas_coldchain`, `admin`): `list_my_companies` & `list_company_members` verified; `find_products` returned **10** products including **`PROD-10` (`Insulated Vaccine Cold-Box 24L`, `cold_chain`, `$185.00`)**; `list_orders` returned **0 orders** (shared orders inaccessible). **PASS**.
  - **ChatGPT (`chatgpt-v2.png`):**
    - Shared (`org_demo_stockroom`, `admin`): `show_order_form` showed **9** products (`PROD-01`..`PROD-09`) and **5** customers; `list_orders` returned **47** orders (45 seeded + 2 `ORD-DRAFT-*`); semantic `find_products` for cold-box/vaccine returned **0** enterprise-only products. **PASS**.
    - Enterprise (`org_atlas_coldchain`, `admin`): `list_my_companies` verified `Atlas Cold-Chain Wholesale`; `list_orders` returned **0 orders** (shared company data inaccessible). **PASS**.

### Live Endpoint & Test Accounts
- `GET /.well-known/oauth-protected-resource/mcp`: **200** (canonical `https://learn-mcp-step-11.moiduddin999.workers.dev/mcp`)
- Unauthenticated `POST /mcp`: **401** with `WWW-Authenticate` Bearer challenge
- Test accounts provisioned in `learn-mcp-step-11-auth` (credentials stored locally in git-ignored `.env.test-accounts`):
  - `alice-step11@stockroom.test` (`org_demo_stockroom`, `admin`, shared tier)
  - `bob-step11@atlas.test` (`org_atlas_coldchain`, `admin`, enterprise tier)
- Live client multi-tenant verification (`claude-v2.png` and `chatgpt-v2.png`): **PASS** for both `org_demo_stockroom` (shared `HYPERDRIVE`) and `org_atlas_coldchain` (enterprise `HYPERDRIVE_ENTERPRISE`). *(Earlier automated `POST /api/auth/sign-in/email` script calls hit Workers Free's 10 ms CPU limit `Error 1102` during `scrypt` verification, and `oauthAccessToken` stores 0 rows because Better Auth issues stateless JWTs; interactive browser OAuth in Claude and ChatGPT succeeded.)*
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
- [x] Deployed to `https://learn-mcp-step-11.moiduddin999.workers.dev/mcp`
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

## Reflection

I learned how Durable Objects maintain consistent per-user state and enforce rate limits.
Infrastructure limits and tenant routing were challenging, so I worked through isolated resource configuration and draft-order testing.
I will study Durable Object concurrency and state management.
