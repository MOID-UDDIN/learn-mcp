Production MCP URL pending. The proposed fallback is https://learn-mcp-step-18.moiduddin555.workers.dev/mcp.

# Step 18 implementation and verification

The staging target is `https://learn-mcp-step-18-staging.moiduddin555.workers.dev/mcp`. Neither remote target has been deployed. The custom-domain requirement remains pending.

Cloudflare account `472218bf3d691faca17ca31ca0a7ddfb` was verified against the Step 16 and 17 Worker inventory and the live OAuth discovery URLs under `moiduddin555.workers.dev`. The same account contains the Step 16–18 D1 and Hyperdrive resources. The earlier `d7da` suffix was incorrect. The scoped staging token uses only Workers Scripts Edit on this account.

Neon rejected the planned schema-only branches from Step 17 because its project contains the legacy `stockroom_event_dispatch` role. The learner approved a dedicated free Step 18 project. It contains six independent app branches, two for each of local dev, staging and production. The schema and demo data were recreated from the repository migrations and seed fixtures. There are separate connector and owner credentials and a separate project for the two CI databases. No Step 17 source database, role or credential was modified.

All eight new databases replayed the 17 migrations. The migration runner now applies the connector-role migration before later grants depend on it. The existing role restrictions, forced RLS policies and pgvector migrations were preserved. All three application environments received synthetic sales fixtures, distinct order markers for the isolation check, and Workers AI `bge-m3` embeddings for 14 policy passages and 19 product descriptions each.

Local, staging and production D1 auth schema migrations were applied. Cloudflare has separate staging and production D1 databases, KV namespaces and four queues each. Both live D1 databases contain the three synthetic organization records. Local dev uses local Cloudflare state and two dedicated Neon branches. The learner created all four Hyperdrive configurations. Independent Cloudflare reads confirmed four distinct IDs and four distinct origins matching the planned databases. Each uses `stockroom_connector` with query caching disabled. The IDs are recorded in [release-bindings.json](release-bindings.json). The account uses eight of ten free Hyperdrive configurations.

The migrated checkout built all four widgets and passed typecheck, architecture checks, four unit tests, 102 Workers integration tests across 11 files, validation for 30 tool-selection fixtures, and all 12 offline retrieval cases. The final dev binding configuration passed a focused rerun of all 29 tenant-isolation and RLS tests. Read-only checks on all six app branches confirmed the restricted connector and dispatch roles, forced RLS on 17 tables per branch, `vector(1024)` and zero visible orders without a tenant context.

MCP Inspector authenticated against `http://localhost:8787/mcp`, listed 28 tools, and read the five-table schema with `describe_schema`. The initial audit found 19 portability warnings. The output schemas now use typed SQL row values, explicit order filter fields, and JSON Schema alternatives for nullable text. A strict Inspector rerun reported no warnings or errors for the 28 tools. Catalog comparison confirmed identical tool inputs, annotations and OAuth metadata. Twenty-three focused sales-tool tests, typecheck and the architecture check passed. Staging and production each built and passed a prebuilt deployment dry run with exactly their four respective live resource IDs. No Cloudflare upload occurred. Cross-client behavior, live Anthropic evals and the authenticated staging gate are pending.

GitHub confirmed that both Step 18 environments restrict deployments to the `main` branch. The isolated CI database secret and the separate Worker auth and confirmation secrets for each mode were sealed before upload, and their GitHub metadata was verified. The learner has no independent production reviewer yet. The production release script requires a configured individual reviewer with self-review prevention plus a matching approval from that reviewer for the current run. Production remains blocked while the reviewer is pending.

The [release procedure](RELEASE.md) and [cross-client plan](CROSS_CLIENT_TEST_PLAN.md) describe the remaining verification. Live CI, authenticated staging checks, live eval comparison, production approval, the client screenshots and a controlled rollback are pending.

## Release readiness

- **Pass:** `learn-mcp-step-18` is the MCP server name declared in the source. The release binding check passed for staging and production.
- **Staging credential verified:** GitHub metadata confirmed `CLOUDFLARE_API_TOKEN` in `step18-staging` and its absence from `step18-production`. GitHub returned 404 for the Step 18 workflow on the fork's `main` branch. The learner's reviewed commit and push of the Step 18 files and workflow will start CI. The first staging run will verify the token in use.
- **Blocked before production:** Staging authentication and isolation, a passing live Anthropic comparison, and an independent reviewer with self-review prevention are required. There is no verified live Step 18 MCP URL or production screenshot.
