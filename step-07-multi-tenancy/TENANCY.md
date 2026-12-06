# TENANCY.md — Multi-Tenant Architecture Decision Record

## 1. Context & Problem

Stockroom's MCP server serves multiple customer companies (*tenants*) from a single Cloudflare Workers deployment (`learn-mcp-step-07`):
- **Shared-plan customers:** Many small distributors who share compute and database infrastructure.
- **Enterprise-plan customers:** Large retailers that require their own isolated database for compliance, noisy-neighbour isolation, and independent backup/restore SLAs.

A single cross-tenant data leak would end Stockroom's business. Multi-tenancy must be enforced in the server's core architecture rather than per-tool ad-hoc checks.

---

## 2. Isolation Models Compared

| Dimension | Shared Schema + RLS (Pool) | Schema per Tenant (Bridge) | Database / Neon Project per Tenant (Silo) |
| --- | --- | --- | --- |
| **Isolation** | Logical (`org_id` + PostgreSQL `FORCE ROW LEVEL SECURITY` + `NOBYPASSRLS` connector role). | Logical namespace separation (`tenant_x.orders`) within one database. | Physical database boundary; separate connection string and Hyperdrive config. |
| **Cost** | Lowest. One database and one Hyperdrive config serve all shared tenants. | Moderate. One database, but catalog metadata grows with tenant count. | Highest. Separate database/project and separate Hyperdrive config per enterprise tenant. |
| **Migrations** | Run once on the shared database. | Must loop over every tenant schema; high risk of partial failure or drift. | Automated script (`npm run db:migrate:all`) applies numbered migrations across shared + all dedicated databases. |
| **Noisy Neighbours** | Shared connection pool and IOPS; mitigated by per-company rate limits and pagination. | Shared connection pool and CPU/IOPS on the same database. | Isolated database and Hyperdrive pool; heavy enterprise queries cannot starve shared tenants. |
| **Backups & Restore** | Point-in-time restore affects all shared tenants together. | Schema-level dump/restore is possible but complex with shared auth/FKs. | Independent backup/restore per enterprise tenant without touching shared customers. |
| **Compliance** | Meets standard SaaS isolation; may not satisfy strict contractual/regulatory "separate DB" clauses. | Often insufficient for auditors requiring separate database instances. | Satisfies enterprise contractual and regulatory data-residency/isolation clauses. |

---

## 3. Decision

We adopt a **hybrid two-tier model** behind a single **Tenant Router** (`src/db.ts` + `src/tenant.ts`):

1. **`shared` tier (default):**
   - All standard companies share the primary Neon database (`neondb` on the `step-07` branch).
   - Every business table carries `org_id` with `FORCE ROW LEVEL SECURITY` enabled.
   - The Worker connects via Cloudflare Hyperdrive (`HYPERDRIVE`, query caching **disabled**) using the least-privilege `stockroom_connector` role (`NOBYPASSRLS`).
   - Every query runs inside `forTenant()`, which opens a transaction and executes `SELECT set_config('app.tenant_id', $1, true)` (transaction-local) before any business SQL runs.

2. **`enterprise` tier:**
   - Enterprise companies get their own dedicated Neon database (`enterprise_tenant`), accessed through a dedicated Hyperdrive binding (`HYPERDRIVE_ENTERPRISE`, query caching **disabled**), also using `stockroom_connector` (`NOBYPASSRLS`) and the exact same numbered migrations + RLS policies.
   - The `sales.tenants` registry table (`org_id`, `tier`, `database_binding_name`) maps each `org_id` to its tier and Hyperdrive binding.
   - Tool, resource, and prompt handlers never know which tier they are running on; they call `forTenantContext(ctx, fn)` and the router selects the right Hyperdrive binding.

---

## 4. Data Surface Map (Where `TenantContext` Flows)

Every authenticated `/mcp` request resolves `TenantContext = { orgId, userId, role, tier, databaseBindingName, scopes }` once in `fetch()` from:
1. Verified OAuth JWT claims (`sub` → `userId`, `org_id` → `orgId`). **Never** from tool arguments.
2. Live D1 `member` table check (`verifyUserOrgMembership`) on every request, ensuring removed members and demoted admins lose access on the very next call.
3. Tenant tier lookup (`resolveTenantRouting`) to determine `shared` vs `enterprise` and the Hyperdrive binding.

| Surface | How Tenant Isolation Is Enforced |
| --- | --- |
| **Sales & Analytics Tools** (`list_orders`, `get_order`, `create_order`, `update_order_status`, `answer_business_question`, `compare_designs`, `describe_schema`) | All queries execute inside `forTenantContext(ctx, ...)`, routing to the tenant's Hyperdrive binding and setting transaction-local `app.tenant_id = ctx.orgId` under `FORCE RLS`. No tool accepts `org_id` or `user_id`. |
| **Company & Member Tools** (`list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`) | `get_company_settings` / `update_company_settings` use `forTenantContext(ctx, ...)` + KV key `tenantKey(ctx, "settings")`. `invite_member` and `remove_member` verify `isAdminRole(ctx.role)` and scope all D1 `member`/`invitation` writes to `ctx.orgId`. `list_my_companies` is read-only and instructs users to reconnect via OAuth to switch companies. |
| **Resources & Prompts** (`sales://schema`, `sales://summary`, `monthly_sales_brief`) | Receive `ctx` from `getTenantContext()`; database reads run inside `forTenantContext(ctx, ...)`. |
| **Workers KV (`SETTINGS_KV`)** | All keys are built with `tenantKey(ctx, ...parts)` → `org:<orgId>:<part1>:...`. Never bare keys like `settings`. |
| **Durable Objects (Step 11+)** | All object names are built with `tenantObjectName(ctx)` → `org:<orgId>:user:<userId>` (or `org:<orgId>` for org-wide objects). |
| **Background Jobs / Events (Steps 12–15)** | Messages/params carry `TenantEnvelope` (`{ orgId, userId, requestId }`), and consumers re-verify live membership and role before acting. |
| **Logs** | Structured logs include `orgId` and `userId` only; never connection strings, tokens, or secrets. |

---

## 5. Invitation Acceptance Constraint

Because this server sends **no outbound email**, `invite_member` records the invitation in D1 (`invitation` table) and returns the invitation ID and acceptance URL (`/accept-invitation?id=<invitationId>`).
- The `/accept-invitation` page requires an active signed-in browser session.
- Acceptance succeeds **only** if the signed-in user's email (`user.email`, with `emailVerified` / verified session identity) matches the invitation's `email` (case-insensitive) and the invitation is `pending` and not expired.
- Any mismatch or unauthenticated request is rejected with `403`.

---

## 6. Cross-Tenant Test Results

Executed via `npm test` (Vitest in `@cloudflare/vitest-plugin` Workers runtime against `step-07-test` Neon branches):

- **`test/tenancy/isolation.test.ts`** (6/6 passing):
  - Tenant helpers (`tenantKey`, `tenantObjectName`, `createTenantEnvelope`) reject empty IDs and format `org:<orgId>:...` keys deterministically.
  - Enterprise routing: Company B (`enterprise` tier) writes orders to the dedicated `enterprise_tenant` database via `HYPERDRIVE_ENTERPRISE`, invisible in the shared database and to Company A.
  - RLS without `WHERE`: Connecting as `stockroom_connector` (`NOBYPASSRLS`) with `app.tenant_id` set to Company A and running `SELECT org_id, order_id FROM sales.orders` (no `WHERE` clause) returns only Company A's rows.
  - KV settings isolation: Company A's cached settings (`org:<orgA>:settings`) never leak to Company B.
  - Live membership & role checks: Demoting an admin to `member` immediately returns a `403` error on the next `update_company_settings` call; removing the member immediately returns HTTP `403` on the next `/mcp` call, even with an unexpired OAuth token.
  - Unauthorized company switch: Submitting `/select-org-submit` for a company the user does not belong to is rejected.
- **`test/rls.test.ts`** and **`test/tools.test.ts`**: All existing RLS and sales tool integration tests pass (54/54).

## 7. Live Production Verification Summary

- **Live Endpoint:** `https://learn-mcp-step-07.moiduddin990.workers.dev/mcp` (OAuth metadata verified `200 OK`).
- **Companies & Routing:**
  - **Karachi Foods (Shared)** (`personal_jjOYH5mLPOInQCk8yj3RnayLkLf7Jg2J`): `shared` tier → `HYPERDRIVE` (`neondb`), orders `ORD-KHI-1001`, `ORD-KHI-1002`.
  - **Lahore Retail (Enterprise)** (`org_lahore_enterprise`): `enterprise` tier → `HYPERDRIVE_ENTERPRISE` (`enterprise_tenant` dedicated Neon DB), orders `ORD-LHE-2001`, `ORD-LHE-2002`.
- **Users & Flows Verified:**
  - `karachi.demo@example.com`: `owner` (admin) in **Karachi Foods (Shared)** and `member` in **Lahore Retail (Enterprise)**; multi-company OAuth selection and client screenshots captured in `claude.png` and `chatgpt.png`.
  - `lahore.admin@example.com`: Verified `POST /api/auth/sign-in/email` (`200 OK`), `POST /accept-invitation` (`200 OK`, `Invitation accepted`), and `admin` role in **Lahore Retail (Enterprise)**.
- **Known Unverified Live Check:** Direct cross-company order-ID rejection (e.g., requesting `ORD-LHE-2001` while connected to **Karachi Foods (Shared)**, or `ORD-KHI-1001` while connected to **Lahore Retail (Enterprise)**) remains **unverified** in live Claude/ChatGPT client testing (covered in automated tests via `test/tenancy/isolation.test.ts`).
