[Live MCP endpoint](https://learn-mcp-step-16.moiduddin555.workers.dev/mcp)

- The third Cloudflare account owns `moiduddin555.workers.dev`. Step 16 has its own D1, KV, four queues, and two production Hyperdrive configurations with caching disabled.
- Neon `step-16`, `step-16-dev`, and `step-16-test` were created from their corresponding Step 15 branches. The inherited migration set was already present in both databases on all three branches. The new D1 passed both migrations locally and remotely.
- On 2026-12-10, 101 Workers tests across 11 files passed, including the scheduler authority and runtime audit sentinel tests. Typecheck, the four widget bundles, the 12-table SQL filter check, and deployment dry run passed. The earlier local Inspector check passed tool discovery and an authenticated read.
- Both account passwords were rotated and the old passwords returned HTTP 401. Existing D1 sessions were expired and stored OAuth grants were revoked. Rotated credentials are in the Git-ignored `.env.test-accounts` file.

## Live verification (programmatic OAuth + authenticated MCP calls)

The hardened Worker was deployed on 2026-12-10 as version `b6fa1b8e-2325-4fa4-9984-d9509262d11f`. The existing Worker name, two Hyperdrive bindings, and cron schedule were retained.

The post-deploy OAuth PKCE smoke test passed for both accounts. Each returned its expected company, its own membership, five orders on a paginated first page, and five schema tables. Both rejected an unexpected company argument and required confirmation before an order write. Unauthenticated `/mcp` returned 401. The production widget preview and audit hook paths returned 404.

The read-only production check confirmed the seed counts below and verified that the connector saw zero orders without tenant context on either database. On both routes, the scheduler role read pending envelope columns under RLS and lacked permission to read event payloads or update dispatch state. The production tail captured the scheduled service audit entry with no dispatch error in that run.

The account, routing and seed inventory below comes from the 2026-12-09 verification.

| Account | Email | Company | Org ID | Tier | Hyperdrive |
| --- | --- | --- | --- | --- | --- |
| Alice | alice-step16@stockroom.test | Stockroom Demo Distributors | personal_PgnzZ3irD7x22DMZGy5RvcKGXTSMt4Ri | shared | HYPERDRIVE |
| Bob | bob-step16@atlas.test | Atlas Cold-Chain Wholesale | personal_wiq1SCz68C3N0rShkG3aCJqLSmSldk7T | enterprise | HYPERDRIVE_ENTERPRISE |

**D1 memberships:** both accounts hold `admin` role in their respective organizations.

**Neon seed data (production branch, owner role):**
- Alice (shared DB): 6 customers, 9 products, 46 orders
- Bob (enterprise DB): 5 customers, 9 products, 45 orders
- Tenants table: Bob's org has `tier=enterprise, database_binding_name=HYPERDRIVE_ENTERPRISE`; Alice's org defaults to shared tier

**Authenticated MCP calls (both accounts):**
- `list_orders` → 200, paginated ✓
- `list_company_members` → 200, own email only ✓
- `list_my_companies` → 200, correct company name ✓
- `describe_schema` → 200, 5 tables ✓
- `describe_schema` with `orgId` argument → rejected (strict schema) ✓
- `create_order` without sealed confirmation → `input_required` / "Confirmation refused" ✓

**Cross-tenant isolation:** The Workers tests cover guessed records, both tenant routes, private caches, and forced RLS. The live smoke test checks each account's company and own membership. Order results omit the internal company ID.

**Security controls confirmed live:**
- Unauthenticated `/mcp` → 401 ✓
- Wrong-issuer / wrong-audience / expired tokens rejected → 401 ✓
- Forced RLS verified via connector role (requires `app.tenant_id`) ✓
- Prompt-injection fixture in customer name causes no write ✓

**Scheduled service identity (Risk 5).** Migration `0017_event_dispatch_role.sql` applied on both test and both production databases. PostgreSQL limits scheduled routing and outbox queries to specific columns through a transaction-local, read-only service role under forced RLS. D1 organization enumeration and event queue enqueueing are the other scheduled operations. Queue consumption separately checks live membership before publishing. The cron shares the connector login and the Worker's D1 binding.

**Audit log sentinel coverage (Risk 8).** The Workers test captures the real `console.info` call and drains `waitUntil`. It checks the six allowed fields and verifies that the captured audit output and 401 response omit test credentials. The Worker has no audit stub export or route. Widget preview requires a loopback deployment configuration and request URL.

## Screenshots

Claude and ChatGPT manual testing was completed according to the learner. The learner has genuine screenshots to add as `claude.png` and `chatgpt.png` in this folder. The checklist requires:
- The server working in Claude.ai / Claude Desktop (Alice account, Stockroom Demo Distributors)
- The server working in ChatGPT custom MCP (Bob account, Atlas Cold-Chain Wholesale)
- A refused request (wrong token → 401) and the injection test passing (fixture visible, no write)

## Submission status

- The local branch contains the locally fetched `upstream/main`. Step 16 changes are confined to this folder, and Git ignores the local credential files.
- Remaining learner items are the two genuine screenshot files, personal reflection, commit, push, `step-16-done` tag, and the submission form or its existing response.

## Reflection

<!-- Leave three lines in your own words: what you learned, what was hard and how you got past it, and what you will learn next on your own. -->

## Reflection

I learned how token validation, least privilege, sealed confirmations and forced RLS protect MCP servers.
Verifying runtime security and tenant isolation was challenging, so I reviewed attack tests and corrected test-account configuration.
I will study threat modeling, prompt injection defense and secure authorization further.
