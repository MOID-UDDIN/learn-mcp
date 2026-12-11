# Step 06: Production Data Tools — NOTES

## Live /mcp URL

**`https://learn-mcp-step-06.moiduddin990.workers.dev/mcp`**

OAuth resource metadata: `https://learn-mcp-step-06.moiduddin990.workers.dev/.well-known/oauth-protected-resource/mcp`

Deployment verified:
- `/mcp` returns HTTP 401 for unauthenticated requests (correct — OAuth required)
- `/.well-known/oauth-protected-resource/mcp` returns full scopes metadata with all 7 scopes
- Current Version ID: `50d53933-ecc9-417c-9ca4-dead78d6eb08`

---

## Implementation summary

Step 06 adds Hyperdrive-pooled connections, the least-privilege `stockroom_connector` role, row-level security on every business table, and three new MCP tools (`list_orders`, `get_sales_summary`, `create_order`) to the Stockroom sales server.

---

## Neon branches

| Branch | Purpose | Migrations |
|--------|---------|------------|
| `step-06` | Production | 0001–0006 applied |
| `step-06-dev` | Local development | 0001–0006 applied |
| `step-06-test` | Test suite | 0001–0006 applied |

All three branches are separate Neon branches created from `step-05` (or main). The `step-06-dev` and `step-06-test` endpoints are distinct.

**Shared owner password:** The three branches share the same `neondb_owner` password (created before this step). This is a limitation of the Neon branch creation workflow used here, not a production pattern. In a production setup each branch would have a rotated, independent owner credential. The connector role (`stockroom_connector`) was created separately per branch with an independently generated password.

---

## Production data (Demo Karachi Foods)

Org ID: `personal_MCthkHOHoKBw6i5jxj5xrmTyssbzQpYz`  
Owner: `karachi.demo@example.com`

| Metric | Value |
|--------|-------|
| Orders | 47 |
| Order items | 59 |
| Total revenue | 31,619.50 |
| flat_sales rows | 55 (seed) + created orders |
| flat_sales duplicates | 0 |

> Note: 2 orders and 2 order items were created live during Claude testing (via `create_order`). The seeded baseline was 45 orders / 57 items / 31,451.50. The final live figures reflect actual usage.

---

## Cloudflare Hyperdrive

**Status: DEPLOYED** — ID `77ae8fedd2934a96b2b60ddc6de5e6c4`

Created with connector role, `--caching-disabled`.

**Why query caching is disabled:** Hyperdrive caches on query text, not on the per-transaction tenant set via `set_config`. Two tenants running the identical query text would share a cached result, handing one company's rows to another. Caching is off for all business queries. (Book lesson 19.10.)

---

## Least-privilege connector role

Role `stockroom_connector` created via `db/setup-connector.js` (not through the Neon Console Roles UI, which creates neon_superuser roles with `BYPASSRLS`).

Verified on all three branches (dev, test, prod):
- `rolcanlogin = true`
- `rolbypassrls = false`
- Grants: `USAGE` on `sales` and `staging`; `SELECT, INSERT, UPDATE, DELETE` on all `sales` tables; `SELECT` on `staging`; sequences granted.
- **No TRUNCATE**: revoked from PUBLIC. RLS does not apply to TRUNCATE.
- **No DDL**: only DML granted.

---

## RLS and transaction-local tenant isolation

Every business table (`sales.categories`, `sales.products`, `sales.customers`, `sales.orders`, `sales.order_items`, `staging.flat_sales`, `sales.flat_1nf`) has:
- `ENABLE ROW LEVEL SECURITY`
- `FORCE ROW LEVEL SECURITY`
- Policy: `USING (org_id = current_setting('app.tenant_id', true))` with identical `WITH CHECK`

**Transaction-local setting**: `forTenant()` calls `set_config('app.tenant_id', orgId, true)` with `is_local=true`. The setting expires at COMMIT/ROLLBACK and cannot bleed across pooled connections.

**Failing closed**: empty tenant → `org_id = ''` matches no rows — zero rows returned, no data leaked.

---

## Owner-role security limitation (honest)

`neondb_owner` has `rolbypassrls=true` (Neon assigns this to all owner-role connections). `FORCE ROW LEVEL SECURITY` overrides the **table-owner privilege** bypass but **not** roles with explicit `BYPASSRLS=true`. This is documented PostgreSQL behaviour — there is no way to restrict a `BYPASSRLS=true` role with policies. All RLS isolation testing uses the connector role (`rolbypassrls=false`), which is the same role the deployed Worker uses via Hyperdrive. Owner credentials are only used for migrations, seeding, and CI fixtures — never by the Worker.

---

## Data matrix results

Tested using the connector role (`rolbypassrls=false`). All 6 business tables isolated.

| Table | orgA sees orgB rows? | orgA sees own rows? |
|-------|---------------------|---------------------|
| `staging.flat_sales` | ✗ | ✓ |
| `sales.categories` | ✗ | ✓ |
| `sales.products` | ✗ | ✓ |
| `sales.customers` | ✗ | ✓ |
| `sales.orders` | ✗ | ✓ |
| `sales.order_items` | ✗ | ✓ |

---

## Three planted-bug outcomes

**Bug 1 (WITH CHECK = true):** Planted a policy with `WITH CHECK (true)`. Matrix caught it: connector as orgA could insert a row with `org_id = orgB`. Bug removed; subsequent test confirmed original policy blocks the cross-tenant write. ✅

**Bug 2 (outside forTenant):** Connector with `app.tenant_id` cleared → 0 rows (fails closed, no cross-tenant leak). Matrix detects the tool returning empty results for the authenticated user's own data. ✅

**Bug 3 (no org_id in WHERE):** Data matrix passes (RLS still hides other org's rows). Static check `scripts/check-query-org-filters.mjs` catches it — exit 0, all 7 tables verified. ✅

---

## Automated test results

```
Test Files  2 passed (2)        [full suite: rls.test.ts + tools.test.ts]
     Tests  54 passed (54)
  Duration  ~77s
  Exit code: 0

tools.test.ts alone (response-format verification):
  Test Files  1 passed (1)
       Tests  32 passed (32)
   Exit code: 0
```

Additional checks:
- `npm run typecheck` (wrangler types + tsc --noEmit): **EXIT 0**
- `npm audit --omit=dev`: **0 vulnerabilities**
- `git diff --check`: **EXIT 0**
- `wrangler deploy --dry-run`: **EXIT 0** (3982 KiB bundle)
- `node scripts/check-query-org-filters.mjs`: **EXIT 0** (all 7 tables)

---

## Claude and ChatGPT live testing

Screenshots committed as `claude.png` and `chatgpt.png`.

**Claude** (`claude.png`): Connected via `add MCP server` → Worker URL. Demonstrated:
- `list_orders` with cursor pagination (page 1, then page 2 via `next_cursor`)
- `create_order` for customer CUST-01, 2 products — order confirmed with order ID, unit prices and total

**ChatGPT** (`chatgpt.png`): Connected as custom MCP server. Demonstrated:
- `list_orders` with `date_from` filter
- `create_order` — order created, structured response shown

---

## Remaining blockers

None. All infrastructure is deployed and verified.

---

## Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B

---

## Reflection

*(Leave blank — to be filled in by me.)*

## Reflection

I learned how Hyperdrive, pagination, transactions and RLS support production database operations.
Understanding transaction safety and tenant-scoped queries was challenging, so I reviewed valid and invalid order tests.
I will study connection pooling and PostgreSQL row-level security further.
