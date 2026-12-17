# Architecture — Step 21 (Stockroom Inventory)

The boundaries below are the controls the learner keeps when coding agents write most of the code (book lesson 15.10). `scripts/check-architecture.sh` enforces the literal forms of each rule and CI runs it; review any rule change independently of changes to the code it governs.

1. **Tenant transactions live in one module.** Only `src/db.ts` opens business-database transactions and sets PostgreSQL's `app.tenant_id` (`forTenant`/`forTenantContext`). Every tool and skill calls that path; nothing else issues `BEGIN`/`COMMIT`/`ROLLBACK` or `set_config('app.tenant_id', …)` against Neon. Tests and migration scripts sit outside the production-source check.
2. **The Postgres driver is imported once.** Only `src/db.ts` imports `pg` at runtime. `src/inventory.ts` may import the `Client` type only (`import type`), never the driver.
3. **Tenant-scoped names come from the tenant module.** Only `src/tenant.ts` builds `org:<orgId>:…` keys and Durable Object names (`tenantKey`, `tenantObjectName`); callers such as `src/user-state.ts` use those helpers and never interpolate org identifiers themselves.
4. **Secrets have single readers.** Only `src/auth.ts` and `src/auth-ui.ts` read `BETTER_AUTH_SECRET`; only `src/confirmation.ts` reads `CONFIRMATION_SECRET`. Worker entry code passes `env` through without touching secret values.
5. **Widgets and Worker code stay apart.** Widget sources under `src/widgets/<name>/` import only React, `react-dom`, `@modelcontextprotocol/ext-apps`, shared contracts from `src/contracts/`, and `src/widgets/shared/`. Worker code imports widget bundles only from `src/widgets/generated/` (built by `scripts/build-widgets.mjs`). `src/contracts/**` imports nothing from Worker modules.
6. **Tool inputs never carry identity.** No MCP tool input schema declares organization or user identifier fields; `orgId`, `userId`, role and tier are resolved once per request in `src/index.ts` from the verified token plus live D1 membership.

Run the checker from the step folder: `bash scripts/check-architecture.sh` (or `npm run check:architecture`).
