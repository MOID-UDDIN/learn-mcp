https://learn-mcp-step-03.moiduddin990.workers.dev/mcp

# Step 03: Resources and Prompts — Notes

> **Deployment Status:** Deployed to Cloudflare Workers (`learn-mcp-step-03`). Automated tests, live protocol checks, MCP Inspector v2.17.0 verification, and Claude/ChatGPT testing are complete.

## Completion Outcome

**Done when:** `learn-mcp-step-03` is deployed as a separate Cloudflare Worker backed by its own `NOTES` KV namespace, preserves all four Step 02 notes tools, exposes notes via `note://{id}` (`resources/list`, `resources/templates/list`, `resources/read`), emits `resources/list_changed` notifications on successful note creation/deletion (verified via `subscriptions/listen` `curl` test), serves the `summarize_notes` prompt with optional `tag` mapping to note categories, passes `npm run typecheck` and all Vitest tests, and is verified in MCP Inspector, Claude, and ChatGPT with screenshots and `NOTES.md` committed and tagged `step-03-done`.

## Learning Status

The eight Step 03 concepts were **reviewed with AI learning assistance**. Direct reading of all required book lessons (`17.1`, `Field guide F8`, `17.2`, optional `20.11`) and independent assessment have **not yet been confirmed**.

## Implementation Progress

### Task 1: Copy and Scaffold Step 03 — Complete
- Copied `package.json`, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `src/index.ts`, and `test/index.test.ts` from `step-02-tool-design/`.
- Renamed package, Worker, and MCP server to `learn-mcp-step-03`, updated test identifiers to Step 03, and set `compatibility_date` to `2026-12-03` (UTC).
- Removed Step 02's KV namespace ID (`NOTES` binding left pending).

### Task 2: Dependency Installation & Audit — Complete
- **Environment:** Node.js `v24.22.3`, npm `11.19.1`.
- **Installation:** `npm install` succeeded (`added 192 packages, and audited 193 packages`, generated `package-lock.json`) with exact preserved dependency versions (`@modelcontextprotocol/server@2.4.0`, `agents@0.34.1`, `zod@4.6.7`, `@cloudflare/vitest-plugin@1.10.2`, `@types/node@24.19.4`, `typescript@7.0.2`, `vitest@5.1.2`, `wrangler@4.170.0`).
- **Installation warnings:** `npm warn deprecated node-domexception@1.0.0` and `install-scripts` notices for `esbuild@0.28.2`, `core-js-pure@3.51.0`, and `workerd@1.20261129.1` (not covered by `allowScripts`).
- **Dependency audit:**
  - `npm audit --omit=dev --json`: **0** production vulnerabilities (56 prod dependencies).
  - `npm audit --json`: **4** high-severity **dev-only** vulnerabilities (`ws` `>=8.0.0 <8.23.0` via `miniflare` -> `wrangler@4.170.0` and `@cloudflare/vitest-plugin@1.10.2`, GHSA-37g9-w4hg-h9qr). Not bundled into the deployed Worker; dependency versions preserved.

### Task 3: Separate KV Namespace & Baseline Verification — Complete
- **Cloudflare KV Namespace:** Created dedicated namespace `learn-mcp-step-03-notes` (ID: `669ed12faf514f2dbd3d34c8821fb621`) and bound it to `NOTES` in `wrangler.jsonc`.
- **Storage Isolation:** Step 02's `NOTES` KV namespace (`fcf1f968eb9c4f859d876271eb429d66`) is completely separate, untouched, and absent from Step 03's configuration.
- **Typecheck (`npm run typecheck`):** Passed with 0 errors (`wrangler types && tsc`); generated `worker-configuration.d.ts` with `NOTES: KVNamespace`.
- **Baseline Tests (`npm test`):** `11/11` Vitest tests passed in isolated local KV storage (`@cloudflare/vitest-plugin`).

### Task 4: MCP Resources & Resource Templates — Complete
- **Resource Architecture & URI Template Design:**
  - Registered `account_note` via `server.registerResource(...)` and `new ResourceTemplate("note://{id}", { list })` from `@modelcontextprotocol/server` (`v2.4.0`), with `mimeType: "text/plain"`.
  - `resources/templates/list` advertises `note://{id}` (`name: "account_note"`, `title: "Account Note"`).
  - `resources/list` reuses the shared `resolveNoteSummary()` helper (KV metadata-first with `isStoredNote` fallback, bounded by `MAX_KV_LIST_PAGES = 5` and `MAX_FALLBACK_READS_PER_CALL = 50`) and emits `{ uri: "note://<id>", name: title, title, description, mimeType: "text/plain" }`.
  - `resources/read` validates `{id}` as a strict UUID, reads `note:<id>` from `env.NOTES`, and returns `text/plain` content with Title, ID, Category, Created timestamp, and Body.
- **Pagination Approach & Limitations:**
  - `McpServer`'s high-level `ResourceTemplate` `list` callback (`ListResourcesCallback`) only receives `(ctx: ServerContext)` and does not expose incoming `resources/list` `cursor` parameters.
  - To avoid silent 20-item truncation or skipping valid notes across KV pages, `list` scans up to `MAX_KV_LIST_PAGES = 5` native KV pages (up to 1,000 keys/page = 5,000 keys, with up to 50 fallback `get()` reads). If a dataset ever exceeds that bound, the supported alternatives are the cursor-paginated `list_notes` tool or a lower-level `setRequestHandler` for `resources/list`.
- **Tool vs. Resource Control Model:**
  - **Tools** (`list_notes`, `get_note`, `create_note`, `delete_note`) are **model-controlled** (the AI model decides when to call them).
  - **Resources** (`note://{id}`) are **application/user-controlled** (the host app or user browses and attaches them directly into conversation context).
- **Security Considerations:**
  - Stored `title` and `body` values returned by `resources/read` are framed as untrusted customer note data (never instructions); however, text framing alone is **not** a complete prompt-injection defense.
  - Invalid UUIDs, unsupported URIs, missing notes, malformed stored notes, and KV failures return clean MCP protocol errors (`ProtocolError` / `ResourceNotFoundError`) without leaking stack traces or secrets.
  - Endpoint remains unauthenticated until Step 04 (fictional demo data only).
- **Automated Testing Results (`npm run typecheck` & `npm test`):**
  - `npm run typecheck`: 0 errors.
  - `npm test`: `17/17` passed (all 11 existing tool tests + 6 new resource tests covering `server/discover`, `resources/templates/list`, empty & populated `resources/list`, `resources/read` parity with `get_note`, error handling, multi-page KV scanning + metadata-free fallback, and untrusted-data framing).

### Task 4B: Resource Pagination & Completeness Correction — Complete
- **Discovered Completeness Issues & Root Causes:**
  1. **Metadata-free notes silently skipped:** `resolveNoteSummary()` previously returned `null` when `MAX_FALLBACK_READS_PER_CALL` (50) was exhausted, causing `resources/list` to skip valid notes beyond 50 without error.
  2. **Silent KV page-limit truncation:** `resources/list` stopped after `MAX_KV_LIST_PAGES` (5) without checking `listed.list_complete`, risking a silently truncated list.
  3. **Error masking:** The `catch` block in `resources/list` replaced thrown `ProtocolError`s with a generic storage error message.
- **Selected Correction & SDK Limitation:**
  - `McpServer`'s `ResourceTemplate` `list` callback (`ListResourcesCallback`) receives only `(ctx: ServerContext)` and does not expose incoming `resources/list` pagination cursors.
  - Updated `resolveNoteSummary()` to return a discriminated union (`"ok" | "malformed" | "budget_exhausted"`) and verify `key.name === noteKey(id)`.
  - `resources/list` now skips only genuinely malformed records, preserves `ProtocolError`s in `catch`, and throws an explicit, recoverable `ProtocolError` if either `MAX_FALLBACK_READS_PER_CALL` (50) or `MAX_KV_LIST_PAGES` (5) prevents returning a complete list — directing clients to use the cursor-paginated `list_notes` tool and `resources/read` (`note://{id}`).
  - Tightened `resources/read` URI validation to require exact canonical `note://<uuid>` (rejecting query strings, fragments, and mismatched stored IDs).
- **Regression Test Results:** `npm run typecheck` passed (0 errors); `npm test` passed **21/21** (11 tool tests + 10 resource/completeness/URI-ambiguity tests).
- **Remaining Limitations:** Clients with >50 metadata-free notes or >5 KV pages (~5,000 keys) must paginate via `list_notes` rather than `resources/list` unless a lower-level `resources/list` handler is added in a later step.

### Task 5: Resource List-Changed Notifications — Complete
- **Implementation:**
  - Exported the module-level `handler = createMcpHandler(createServer)` (`StatelessMcpHandler` from `agents/mcp/server`) and added `notifyResourcesListChanged()` calling synchronous `handler.notify.resourcesChanged()` inside a `try/catch`.
  - Triggered **only** after successful `notesKv.put(...)` in `create_note` and successful `notesKv.delete(...)` in `delete_note`.
  - Read-only tools (`list_notes`, `get_note`), resource operations (`resources/list`, `resources/read`), validation errors, missing-note deletes, and failed KV writes do **not** emit notifications.
  - Notification errors are swallowed so completed KV mutations never fail or retry.
- **Subscription Architecture & Limitations:**
  - `createMcpHandler` creates an in-process `InMemoryServerEventBus`. A client opens a `subscriptions/listen` SSE stream (`params.notifications: { resourcesListChanged: true }`), receives `notifications/subscriptions/acknowledged`, and receives `notifications/resources/list_changed` when `handler.notify.resourcesChanged()` fires on the same handler instance.
  - Disconnected clients and other Cloudflare Worker isolates do not receive in-memory bus events (acceptable for Step 03; cross-isolate delivery belongs to Durable Objects / Events in later steps).
  - Receiving `notifications/resources/list_changed` does not guarantee immediate global KV consistency (KV propagation can take up to ~60 seconds across edge locations).
- **Automated Testing (`npm run typecheck` & `npm test`):**
  - `npm run typecheck`: 0 errors.
  - `npm test`: **25/25** passed (11 tool tests + 10 resource tests + 4 notification tests covering `server/discover` `resources.listChanged: true`, wire-level `subscriptions/listen` SSE `acknowledged`, `handler.notify.resourcesChanged()` spy triggers, and notifier-failure resilience). Note: `@cloudflare/vitest-plugin` (`workerd`) enforces cross-request stream I/O isolation, so two-request live SSE delivery is verified manually with `curl.exe` against `npm run dev`.
- **Manual Notification Test (PowerShell `curl.exe` against `http://localhost:8787/mcp`):**
  - **Terminal 1:** `curl.exe -N -X POST http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: subscriptions/listen" -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"subscriptions/listen\",\"params\":{\"notifications\":{\"resourcesListChanged\":true},\"_meta\":{\"io.modelcontextprotocol/protocolVersion\":\"2026-07-28\",\"io.modelcontextprotocol/clientInfo\":{\"name\":\"curl-listener\",\"version\":\"1.0.0\"},\"io.modelcontextprotocol/clientCapabilities\":{}}}}'` (press `Ctrl+C` to close).
  - **Terminal 2:** `curl.exe -X POST http://localhost:8787/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -H "MCP-Protocol-Version: 2026-07-28" -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" -d '{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"create_note\",\"arguments\":{\"title\":\"Curl notification test\",\"body\":\"Fictional note for Step 03 notification test.\",\"category\":\"follow_up\"},\"_meta\":{\"io.modelcontextprotocol/protocolVersion\":\"2026-07-28\",\"io.modelcontextprotocol/clientInfo\":{\"name\":\"curl-writer\",\"version\":\"1.0.0\"},\"io.modelcontextprotocol/clientCapabilities\":{}}}}'`

### Task 6: `summarize_notes` MCP Prompt — Complete
- **Prompt Registration & Argument Design:**
  - Registered `summarize_notes` (`title: "Summarize Account Notes"`) via `server.registerPrompt(...)` with `SummarizeNotesArgsSchema` (`z.object({ tag: z.enum(["follow_up", "pricing", "general", "all"]).optional() })`).
  - `prompts/list` advertises `tag` with `required: false`. Unsupported values (e.g. `"urgent"`, `""`, `123`) are rejected with `-32602` Invalid params.
- **Tag-to-Category Mapping & Weekly Window:**
  - `tag` is a **prompt-level alias** for the existing `category` field (`pricing` → `pricing`, `follow_up` → `follow_up`, `general` → `general`, `all` or omitted → `all`). Stored KV notes keep their existing `category` field unchanged.
  - "Weekly summary" is defined as a **rolling 7-day UTC window** using each note's `createdAt` timestamp, explicitly warning the model not to assume KV listing order is chronological.
- **`prompts/get` vs. `tools/call` & Instructions vs. Execution:**
  - `prompts/get` is **user-controlled** (surfaced as a slash command/menu item) and returns **message instructions only** — it never executes tools, mutates KV, or generates an AI summary on the server. The client's model subsequently decides whether and how to execute `list_notes` and `get_note` (or read attached `note://{id}` resources) based on those instructions.
  - `tools/call` is **model-controlled** and executes a specific server-side action with validated inputs/outputs.
- **Why Prompts Are Rarely Used Today vs. Skills over MCP (Step 10):**
  - MCP prompts remain in the spec (not deprecated), but few servers use them today because a person must manually pick them from a menu and client support varies.
  - **Skills over MCP** (Step 10, `skill://` resources) are **model-discovered and loaded on demand** when relevant to user intent, carry richer procedural know-how, and work more consistently across clients.
- **Server Primitive Review (Tools vs. Resources vs. Prompts):**
  - `list_notes`, `get_note`, `create_note`, `delete_note` → **Tools** (model-controlled actions; `create_note`/`delete_note` have side effects; `list_notes` has pagination/category parameters; `get_note` provides a reliable fallback when clients don't attach resources).
  - `note://{id}` (`account_note`) → **Resource Template** (application/user-controlled read-only context that reps/hosts can browse and attach).
  - `summarize_notes` → **Prompt** (user-controlled canned weekly summary workflow template; in Step 10, reusable procedures move to Skills over MCP).
- **Client Compatibility & Automated Test Results:**
  - Not all MCP clients surface resources or prompts identically in their UI (which is why `summarize_notes` preserves `get_note` as a tool fallback alongside `note://{id}`).
  - `npm run typecheck`: 0 errors; `npm test`: **28/28** passed (11 tool tests + 10 resource tests + 4 notification tests + 3 prompt tests).

### Task 7B: Live Local Verification & Self-Grading — Complete
- **Two-Terminal `curl.exe` SSE Notification Test (Manual):** Succeeded against `npm run dev` (`http://localhost:8787/mcp`). Terminal 1 observed both `notifications/subscriptions/acknowledged` and `notifications/resources/list_changed` when Terminal 2 created note `6025ac65-7a89-4aa0-9f4f-683189dfc9b3` (`"Curl notification test"`). Local cross-request SSE delivery succeeded in `wrangler dev` despite `@cloudflare/vitest-plugin`'s cross-request stream I/O restriction.
- **12-Point Local MCP Verification (`http://localhost:8787/mcp`):** **12/12 passed**:
  1. `tools/list` advertised all 4 tools (`list_notes`, `get_note`, `create_note`, `delete_note`).
  2. `server/discover` advertised `capabilities.tools.listChanged`, `capabilities.resources.listChanged`, and `capabilities.prompts.listChanged`.
  3. `resources/list` listed `note://6025ac65-7a89-4aa0-9f4f-683189dfc9b3`.
  4. `resources/templates/list` advertised `note://{id}` (`account_note`, `text/plain`).
  5–6. `resources/read` on `note://6025ac65-7a89-4aa0-9f4f-683189dfc9b3` matched `get_note` data verbatim with untrusted-data framing.
  7. `prompts/list` advertised `summarize_notes` with optional `tag` (`required: false`).
  8–9. `prompts/get` worked without `tag` (`category: "all"`) and with `tag: "pricing"`.
  10. Invalid/ambiguous URIs (`note://not-a-uuid`, `note://<id>?foo=bar`, `file:///etc/passwd`) returned `-32602` errors.
  11. Invalid `tag: "urgent"` returned `-32602` error.
  12. Temporary note creation (`3c2b54e3-2b84-4635-9a90-8d3ad14445a4`) appeared in `resources/list` and disappeared after `delete_note`, leaving `6025ac65-7a89-4aa0-9f4f-683189dfc9b3` intact.

### Task 8: Cloudflare Deployment & Live Verification — Complete
- **Live Endpoint:** `https://learn-mcp-step-03.moiduddin990.workers.dev/mcp`
- **Deployment Details:** Version ID `b44a7359-9223-4a0a-a0ad-a78754c519bd`, upload size `1260.79 KiB` (gzip `219.52 KiB`), Worker startup time `112 ms`, bound to Step 03 `NOTES` KV (`669ed12faf514f2dbd3d34c8821fb621`).
- **Remote Protocol Verification:** Verified `server/discover` (all three primitives + `listChanged: true`), `tools/list`, `resources/list`, `resources/templates/list`, `prompts/list`, `prompts/get` (without `tag` and with `tag: "pricing"`), `-32602` errors on invalid resource URI and invalid `tag`, and HTTP `404` on `/health`.
- **Fictional Demo Notes (preserved in Step 03 remote KV for client testing):**
  - `Demo Karachi Foods - Pricing Request` (`pricing`): ID `4c8f65f7-20df-42f0-84f5-903cf98ca3bf`, URI `note://4c8f65f7-20df-42f0-84f5-903cf98ca3bf` (verified via `get_note` and `resources/read`).
  - `Demo Lahore Traders - Follow-up` (`follow_up`): ID `85ff78da-7947-4c2b-a809-967a881a8695`, URI `note://85ff78da-7947-4c2b-a809-967a881a8695` (verified via `get_note` and `resources/read`).
- **Previous Servers Verified (read-only `tools/list`):**
  - `https://learn-mcp-step-01.moiduddin990.workers.dev/mcp` (`learn-mcp-step-01`: `greet`, `get_time`) — operational.
  - `https://learn-mcp-step-02.moiduddin990.workers.dev/mcp` (`learn-mcp-step-02`: `list_notes`, `get_note`, `create_note`, `delete_note`) — operational.
- **Pending Submission Evidence:** Live testing and screenshots (`claude.png`, `chatgpt.png`) in Claude.ai and ChatGPT, plus your 3-line Reflection.

### Task 9B: Cross-Client & MCP Inspector Verification — Complete
- **Claude (`claude.ai`, `claude.png`):**
  - Custom MCP connector connected successfully to `https://learn-mcp-step-03.moiduddin990.workers.dev/mcp`.
  - Discovered all 4 tools (`list_notes`, `get_note`, `create_note`, `delete_note`).
  - Native `summarize_notes` prompt discovered via Plugins menu, optional `pricing` tag selected, instructions attached/executed, and accurate 7-day pricing summary generated.
  - Native MCP resources discovered via `Plugins > Files`; `Demo Karachi Foods - Pricing Request` (`note://4c8f65f7-20df-42f0-84f5-903cf98ca3bf`) attached and summarized successfully.
- **ChatGPT (custom MCP server, `chatgpt.png`):**
  - Custom MCP connector connected successfully; all 4 tools available and `list_notes` retrieved both fictional customer notes (`Demo Karachi Foods - Pricing Request` and `Demo Lahore Traders - Follow-up`).
  - **Client UI limitation (not a server gap):** Native MCP resource discovery/reading and native MCP prompt discovery/retrieval (including optional `tag` selection) were unavailable in ChatGPT's current connector UI. Expanded raw tool traces were not independently verified.
- **MCP Inspector v2.17.0 Fallback Verification (`inspector-resources.png`, `inspector-prompts.png`):**
  - Connected via Streamable HTTP to `https://learn-mcp-step-03.moiduddin990.workers.dev/mcp` (`learn-mcp-step-03`).
  - `inspector-resources.png`: Confirmed both listed resources and `Account Note` template (`note://{id}`), and read `note://4c8f65f7-20df-42f0-84f5-903cf98ca3bf` (`text/plain`).
  - `inspector-prompts.png`: Confirmed `Summarize Account Notes` (`summarize_notes`) listed, retrieved with `tag: "pricing"`, and returned all 11 instructions targeting `category: "pricing"`.

## Self-Grading (Panaversity AI Method)

- **Correctness: 9.5 / 10** — `npm run typecheck` (0 errors), `npm test` (28/28), 12/12 local checks, live two-terminal `curl.exe` SSE notifications, live remote Cloudflare deployment checks, Claude native resources & prompts (`claude.png`), ChatGPT tool retrieval (`chatgpt.png`), and MCP Inspector v2.17.0 (`inspector-resources.png`, `inspector-prompts.png`) all pass. Remaining gaps: ChatGPT UI lacks native resource/prompt surfaces (fallback verified in Inspector), ChatGPT raw tool traces were not independently inspected, and direct reading of all required book lessons is not yet confirmed.
- **Security & Tenant Isolation (Step 03 scope): 8.5 / 10** — Strict Zod 4 schemas, canonical `note://<uuid>` URI validation, safe `ProtocolError`/`ResourceNotFoundError` responses without stack trace leakage, untrusted-data framing, and 0 production vulnerabilities. Remaining gaps: `/mcp` is public/unauthenticated until Step 04 (fictional data only), text framing is not a complete prompt-injection defense, and `npm audit` has 4 dev-only `ws` vulnerabilities.
- **Clarity & Maintainability: 9.3 / 10** — Clean `src/index.ts` with `AsyncLocalStorage<Env>`, shared `resolveNoteSummary()` helper, explicit completeness errors on `resources/list`, and clear separation of tools, resources, notifications, and prompts. Remaining gap: `resources/list` cannot cursor-paginate via `ResourceTemplate` above 50 metadata-free notes or 5 KV pages without a lower-level handler.

## Official Submission Checklist Status

- [x] Fork synced with bootcamp repo before starting Step 03
- [x] Code in `step-03-resources-and-prompts/` (ready for commit/push in GitHub Desktop)
- [x] No secrets committed (`.dev.vars` absent)
- [x] Deployed to own Cloudflare account and `/mcp` URL works
- [x] Works in claude.ai (`claude.png`)
- [x] Tested in ChatGPT (`chatgpt.png`) + ChatGPT resource/prompt UI limitation documented + MCP Inspector fallback verified (`inspector-resources.png`, `inspector-prompts.png`)
- [x] `NOTES.md` starts with live `/mcp` URL
- [ ] **Reflection:** Review/edit the AI-assisted draft below into your own words before committing
- [ ] Tagged `step-03-done` and pushed in GitHub Desktop
- [ ] Submission form updated

## Reflection (AI-Assisted Draft — Review and Edit in Your Own Words)

- I learned how MCP tools, resources, and prompts serve different purposes and how resource list-changed notifications work.
- Understanding notification delivery and client compatibility was challenging, but I addressed these challenges through automated tests, a successful two-terminal SSE test, and MCP Inspector verification.
- Next, I will independently study MCP authorization, OAuth, Better Auth, and D1 before building Step 04.
