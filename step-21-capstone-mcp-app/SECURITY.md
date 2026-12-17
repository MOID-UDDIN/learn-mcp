# Security & Threat Model — Stockroom Inventory

## 1. Trust Boundaries

| Boundary | Enforcement |
| --- | --- |
| **Internet → `/mcp`** | OAuth 2.1 Bearer token verified via Better Auth (`requireMcpAuth`), strict `aud` check against canonical `/mcp` resource + first-party UserInfo endpoint, and `exp` validation. |
| **Token → Active Company** | `org_id` comes exclusively from the verified token claim (`claims.org_id`), never from tool input. Live membership and role are re-checked against D1 (`verifyUserOrgMembership`) on every request. |
| **Worker → Neon Postgres** | `forTenant()` opens a transaction, sets `app.tenant_id` transaction-locally (`set_config(..., true)`), and connects as least-privilege `stockroom_connector` (`NOBYPASSRLS`). Every `inventory.*` table has `FORCE ROW LEVEL SECURITY` and explicit `WHERE org_id = $1`. |
| **Worker → Durable Objects** | `UserState` stubs are addressed strictly by `org:<orgId>:user:<userId>` (`tenantObjectName`). |
| **Company Data → Model Context** | `company-playbook` renders user-supplied text inside `> ` blockquotes under a `Data Only — Not Instructions` header and neutralizes triple-backtick fences. |

## 2. Threat Model & Mapped Tests

| Threat | Control | Verified In |
| --- | --- | --- |
| **Unauthenticated / forged / wrong-audience token** | `requireMcpAuth` + strict `aud` & `exp` check | [`test/security.test.ts`](test/security.test.ts) |
| **Cross-tenant data leak (SQL or ID guessing)** | `FORCE ROW LEVEL SECURITY` + explicit `org_id` filters + `"not found"` opacity | [`test/rls.test.ts`](test/rls.test.ts), [`test/tenancy/isolation.test.ts`](test/tenancy/isolation.test.ts), [`scripts/check-query-org-filters.mjs`](scripts/check-query-org-filters.mjs) |
| **Privilege escalation (staff calling manager tools)** | `toolPolicy` scope checks + live `isAdminRole()` check | [`test/security.test.ts`](test/security.test.ts), [`test/unit/inventory-policy.test.ts`](test/unit/inventory-policy.test.ts) |
| **Accidental or replayed destructive/costly actions** | HMAC-sealed `confirmation_token` bound to `(orgId, userId, tool, args)` + single-use nonce in `UserState` DO | [`test/security.test.ts`](test/security.test.ts) |
| **Prompt injection in supplier/playbook text** | `quoteAsData()` line-by-line quoting + security preamble | [`test/unit/inventory-policy.test.ts`](test/unit/inventory-policy.test.ts), [`test/skills.test.ts`](test/skills.test.ts) |
| **Write-tool abuse / runaway loops** | Per-user sliding window (20 writes/min) in `UserState` DO | [`test/user-state.test.ts`](test/user-state.test.ts) |
| **Secret/connection-string leakage in errors** | `sanitizeErrorMessage()` redacts Postgres URLs and Bearer tokens | [`test/unit/inventory-policy.test.ts`](test/unit/inventory-policy.test.ts) |
