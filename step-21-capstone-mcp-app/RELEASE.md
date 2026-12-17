# Step 21 release and rollback procedure — Stockroom Inventory

**Status:** isolated staging and production resources are provisioned (`release-bindings.json` holds the live D1 and Hyperdrive IDs), and both the staging (`learn-mcp-step-21-staging`) and production (`learn-mcp-step-21`) Cloudflare Workers are deployed. Production demo tenants (`org_demo_stockroom` and `org_acme_retail`) and the Better Auth demo manager account are provisioned, the production MCP endpoint has been smoke-tested, and Claude and ChatGPT production testing has been completed. The release checklist, environment safeguards, and rollback procedure below remain applicable.

## Environments

| Mode | Worker | Resources | Auth URL |
| --- | --- | --- | --- |
| dev | local only (`cf dev --mode dev`) | loopback Postgres via `.dev.vars` Hyperdrive connection string, local D1 | http://localhost:8787 |
| staging | `learn-mcp-step-21-staging` | isolated staging D1 + Hyperdrive | https://learn-mcp-step-21-staging.moiduddin32.workers.dev |
| production | `learn-mcp-step-21` | isolated production D1 + Hyperdrive | https://learn-mcp-step-21.moiduddin32.workers.dev |

Each mode deploys its own Worker name, so earlier bootcamp steps stay live. Durable Objects (`UserState`, `PasswordKdf`) are exported by the same Worker that serves `/mcp`; there are no queues or Workflows in this product.

## Release checklist

1. **Freeze the candidate.** Record the Git SHA and run, from the step folder: `npm run typecheck && npm run build:widgets && npm run test:unit && npm run check:architecture && npm run evals -- --validate && node scripts/check-query-org-filters.mjs`, then the full integration suite (`npm run db:migrate && npm run db:seed && npm test`) against the disposable loopback database.
2. **Provision isolated remote resources** (once, by hand, with your approval): one staging D1 and one production D1 (`learn-mcp-step-21-staging-auth`, `learn-mcp-step-21-auth`), one staging and one production Neon branch, and one Hyperdrive per branch (query caching off). Write each ID into `release-bindings.json` (D1 UUIDs; 32-hex Hyperdrive IDs) and confirm `npm run check:release` passes. Hyperdrive requests hold the database password, so create them with `npx cf hyperdrive create` in your own terminal.
3. **Apply D1 auth migrations remotely** per mode: `npx cf d1 migrations apply <database-id>` (remote by default; local first during development).
4. **Apply Neon migrations** with the branch owner's connection string in a git-ignored `.env.neon` / `.env.step21.remote` under `TARGET_ENV=staging` / `TARGET_ENV=prod` owner URLs.
   - **Staging:** seed the staging branch with the two sample companies (`TARGET_ENV=staging npm run db:seed`).
   - **Production (dedicated demo tenants only):** blanket or arbitrary production seeding is **prohibited**. Production demo provisioning is permitted **only** for the two dedicated demo tenants (`org_demo_stockroom` and `org_acme_retail`) using idempotent `ON CONFLICT DO NOTHING` / `INSERT OR IGNORE` operations that preserve all existing customer data and never drop, reset, truncate, or overwrite tables. Before running, inspect existing production records for ID conflicts, then run `TARGET_ENV=prod ALLOW_PROD_DEMO_SEED=1 npm run db:seed` (or `ALLOW_PROD_DEMO_SEED=1 DEMO_PASSWORD=<strong-password> node scripts/provision-prod-demo.mjs` to also create/verify the Better Auth demo manager account via `/api/auth/sign-up/email` and bind `owner` memberships in production D1). Never copy staging secrets, session tokens, or password hashes into production, and never commit credentials.
5. **Set Worker secrets** per mode with `npx cf workers secrets update <NAME>` in your own terminal: `BETTER_AUTH_SECRET` and `CONFIRMATION_SECRET` (distinct per mode, ≥32 random characters).
6. **Deploy staging:** `npm run deploy:staging`. Smoke-test on the staging URL: `GET /health`, `GET /.well-known/oauth-protected-resource/mcp`, unauthenticated `POST /mcp` returns 401, OAuth sign-in/company selection/consent completes, `tools/list` shows the twenty tools with their `ui://` links, one authenticated read renders a widget, and a staff-role token is refused on `receive_purchase_order`.
7. **Evaluate before production.** Run the 25-prompt manual pass in Claude and ChatGPT against staging (`evals/inventory-evals.json`), and optionally `npm run evals -- --choice` after approving the paid API usage. Record results in NOTES.md.
8. **Deploy production:** `npm run deploy:production` (same smoke list on the production URL). Capture `claude.png` and `chatgpt.png` from the production connection and put the live `/mcp` URL at the top of NOTES.md.

## Rollback

1. `npx cf workers versions list` (or the Cloudflare dashboard) to find the last known-good version of the production Worker; record both version IDs before acting.
2. Roll back with `npx cf workers versions rollback <version-id>`; confirm the bindings list is unchanged for that version (same D1, Hyperdrive, Durable Object exports).
3. Re-run the smoke list immediately after rollback and compare error rate and latency in Workers observability against the pre-rollback interval.
4. Roll back immediately, without further gates, on tenant disclosure, broken authentication, data-integrity failure or a sustained error increase.
5. Database changes are not reverted by a Worker rollback: migrations here are additive (three forward-only files). If a bad migration shipped, stop writes, record affected rows, and restore the Neon branch from its point-in-time restore; D1 auth data is append-mostly and tolerant of the extra tables.
6. Record the incident, both version IDs and the recovery in NOTES.md.
