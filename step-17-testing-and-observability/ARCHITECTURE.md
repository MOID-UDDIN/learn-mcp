# Architecture

1. Only `src/db.ts` may open business database transactions or set PostgreSQL's `app.tenant_id`. Business queries use the existing tenant transaction path. Tests and migration scripts are outside the production source check.
2. Only `src/db.ts` may import the PostgreSQL driver at runtime. The existing type-only imports in `src/events.ts`, `src/imports.ts`, and `src/retrieval.ts` are allowed.

3. Only `src/tenant.ts` may build tenant-scoped KV keys and Durable Object names. Use `tenantKey` and `tenantObjectName` from callers.

4. Only `src/auth.ts` and `src/auth-ui.ts` may read `BETTER_AUTH_SECRET`. Only `src/confirmation.ts` may read `CONFIRMATION_SECRET`.

Run `bash scripts/check-architecture.sh` from the step folder. The checker blocks the source forms documented in its header. Review any rule change independently of changes to the code it governs. Additional boundaries remain subject to individual learner approval.

5. Widget source may import other widgets, browser dependencies, and browser-safe modules in src/contracts. Worker code imports widget bundles from src/widgets/generated. Shared contracts do not import Worker modules.

6. MCP tool inputs may not declare organization or user ID fields. Both identities come from the verified token and current membership.
