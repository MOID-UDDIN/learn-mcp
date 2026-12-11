Live MCP URL: https://learn-mcp-step-10.moiduddin990.workers.dev/mcp

## Step 10: Skills over MCP — Build & Verification Notes

### Client Support Status
- **Extension:** `io.modelcontextprotocol/skills` (Beta) via `@modelcontextprotocol/server/ext/skills` (`@modelcontextprotocol/server@2.4.0`).
- **Official Client Support Matrix:** `io.modelcontextprotocol/skills` is in Beta with selective host adoption (Claude / Claude Code public beta on eligible plans; partial support in ChatGPT).
- **Observed in Live Client Testing:** Native skill loading (`skills/list` / `skills/get` / `skill://` auto-approval) was **unsupported** in both tested Claude and ChatGPT clients at the time of testing.
- **Fallback:** All existing tools (`get_sales_summary`, `list_orders`, `create_order`, `update_company_playbook`, etc.) and React `ui://` widgets remain fully functional when a client does not load Skills.

### What Was Built
- **Isolated Step 10 resources:** Worker `learn-mcp-step-10`, D1 `learn-mcp-step-10-auth`, KV `learn-mcp-step-10-kv`, Hyperdrive `learn-mcp-step-10-hyperdrive` & `learn-mcp-step-10-hyperdrive-enterprise` (caching disabled), and Neon `step-10` branches inherited from Step 09.
- **Shared skill (`monthly-sales-review`):** Defined in `src/skills/monthly-sales-review/SKILL.md` and `src/skills/skills.ts`; orchestrates `get_sales_summary` (`sales-chart` widget), `list_orders` (`orders-table` widget), and `get_company_settings`.
- **Per-company skill (`company-playbook`):** Stored in `sales.company_playbooks` (`db/migrations/0011_company_playbook.sql`) with `ENABLE` + `FORCE ROW LEVEL SECURITY` and `stockroom_connector` grants. Rendered inside a fixed server template that quotes company-supplied text strictly as reference data (`> ...`, neutralizing triple backticks).
- **Admin-only tool (`update_company_playbook`):** Strict Zod 4 validation (`min(1).max(500)` per field), `isAdminRole(ctx.role)` check, `sales:write` scope check, and forced-RLS upsert.
- **Private caching & digests:** `SkillsExtension` configured with `cacheHint: { ttlMs: 0, cacheScope: "private" }` and SHA-256 digests via `skillEntry()` so updates trigger client re-approval.

### Automated Verification Results (Local Workers Runtime)
- `npm run typecheck` (`wrangler types && tsc`): **PASS**
- `node scripts/check-query-org-filters.mjs`: **PASS** (all 8 table checks passed)
- `npm run build:widgets`: **PASS** (`orders-table.html`, `sales-chart.html`, `order-form.html`)
- `npm test` (`vitest run`): **PASS** (**76 / 76** tests passed across 6 test files, including `test/skills.test.ts` covering `skills/list`, `skills/get`, `resources/read`, `cacheScope: "private"`, cross-tenant isolation, digest changes, data-only quoting, member rejection, and tool fallback)
- Live endpoint discovery checks: `/.well-known/oauth-protected-resource/mcp` returned `200` with canonical `/mcp` resource; unauthenticated `POST /mcp` returned `401` with `WWW-Authenticate` Bearer challenge.

### Live Client Testing Results (Claude & ChatGPT)
- **OAuth authentication:** Passed in both tested clients.
- **Active role observed:** `admin` (rather than `owner`).
- **`update_company_playbook`:** Passed.
- **React `ui://` widgets:** Rendered.
- **Date range data:** November 2026 returned no sales records.
- **Native skill loading:** Unsupported in both tested clients.
- **Live cross-tenant testing:** Inconclusive in live client sessions (automated cross-tenant isolation passed in `vitest`, but live second-account isolation in Claude/ChatGPT remains inconclusive).
- **Screenshots:** `claude.png` and `chatgpt.png` saved in `step-10-skills-over-mcp/` (verified valid PNGs).

### Project Defence
- **Video link:** https://youtu.be/Qw8T3WI_nEg

### Submission Checklist Status
- [x] Code in `step-10-skills-over-mcp/` and no secrets tracked (`.dev.vars`, `.env.test-accounts` git-ignored)
- [x] Deployed to `https://learn-mcp-step-10.moiduddin990.workers.dev/mcp`
- [x] Tenant isolation verified in automated suite (`skills/list`, `skills/get`, `resources/read`, `cacheScope: "private"`, forced RLS)
- [x] Tested in Claude and ChatGPT with `claude.png` and `chatgpt.png` saved; client support limitations documented honestly above
- [x] Project defence recorded: https://youtu.be/Qw8T3WI_nEg
- [x] `NOTES.md` starts with live `/mcp` URL
- [ ] **Practice questions:** Add own answers (`Practice: 1 ..., 2 ...`)
- [ ] **Reflection:** Add three lines in your own words below
- [ ] Commit, tag `step-10-done`, and push in **GitHub Desktop**, then update the submission form

### Reflection
- *What I learned:* [WRITE YOUR OWN REFLECTION]
- *What was hard and how I got past it:* [WRITE YOUR OWN REFLECTION]
- *What I will learn next on my own:* [WRITE YOUR OWN REFLECTION]

## Reflection

I learned how shared and company-specific skills provide reusable business instructions.
Separating common playbooks from private company information was challenging, so I reviewed tenant-scoped access.
I will study skill design, versioning and secure distribution.
