Live MCP URL: https://learn-mcp-step-07.moiduddin990.workers.dev/mcp

## Step 07 Notes

- **Worker:** `learn-mcp-step-07`
- **Databases & Bindings:**
  - Auth DB (Cloudflare D1): `learn-mcp-step-07-auth` (`AUTH_DB`)
  - Settings Cache (Workers KV): `learn-mcp-step-07-kv` (`SETTINGS_KV`)
  - Shared Neon DB (`neondb` on `step-07` branch): `HYPERDRIVE` (query caching disabled, `stockroom_connector` role with `NOBYPASSRLS`)
  - Dedicated Enterprise Neon DB (`enterprise_tenant` on `step-07` branch): `HYPERDRIVE_ENTERPRISE` (query caching disabled, `stockroom_connector` role with `NOBYPASSRLS`)
- **Tenancy ADR:** See [TENANCY.md](./TENANCY.md).
- **Automated Tests:** `npm run typecheck` (0 errors) and `npm test` (3 files, 60/60 passed: `test/tenancy/isolation.test.ts`, `test/rls.test.ts`, `test/tools.test.ts`).

## Live Testing Results

- **Company 1 — Karachi Foods (Shared)** (`personal_jjOYH5mLPOInQCk8yj3RnayLkLf7Jg2J`, `shared` tier via `HYPERDRIVE`):
  - `karachi.demo@example.com` (`owner`) connected and accessed shared-tier orders (`ORD-KHI-1001`, `ORD-KHI-1002`).
- **Company 2 — Lahore Retail (Enterprise)** (`org_lahore_enterprise`, `enterprise` tier via `HYPERDRIVE_ENTERPRISE` dedicated DB):
  - `karachi.demo@example.com` (`member`) belongs to both companies for OAuth company switching.
  - `lahore.admin@example.com` (`admin`) verified login (`POST /api/auth/sign-in/email` → `200 OK`) and invitation acceptance (`POST /accept-invitation?id=inv_lahore_admin_step07` → `200 OK`), and dedicated enterprise orders (`ORD-LHE-2001`, `ORD-LHE-2002`) are seeded.
- **Screenshots:** `claude.png` and `chatgpt.png` saved in `step-07-multi-tenancy/`.
- **Unverified Live Case:** Direct order-ID rejection across companies (`ORD-LHE-2001` from Karachi Foods or `ORD-KHI-1001` from Lahore Retail) remains **unverified** in live client testing.

## Reflection

- _To be completed in your own words (3 lines: what you learned, what was hard and how you got past it, what you will learn next on your own) before tagging `step-07-done`._

## Reflection

I learned how shared and dedicated databases provide different levels of tenant isolation.
Understanding tenant routing was challenging, so I compared company-specific access and cross-tenant rejection tests.
I will explore multi-tenant database architecture and authorization patterns.
