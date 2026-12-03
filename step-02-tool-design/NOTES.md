https://learn-mcp-step-02.moiduddin990.workers.dev/mcp

# Step 02: Designing Good Tools — Notes

## Completion Outcome

Done when: Stockroom has four clearly designed notes tools backed by a separate Cloudflare Workers KV namespace, with validated inputs, structured outputs, appropriate annotations, recoverable errors, passing tests, and demonstrated correct tool selection in Claude and ChatGPT.

## Learning Status

The following nine Step 02 concepts were **reviewed with learning assistance** (direct reading of all required book lessons and independent assessment are not yet confirmed):

1. Tool naming and selection
2. Recoverable tool errors
3. Input schemas and Zod validation
4. Stateless servers
5. Untrusted output and prompt injection
6. Cloudflare Workers KV
7. Structured output
8. Tool annotations
9. Tool granularity

## Implementation Summary

- Built a stateless remote MCP server (`learn-mcp-step-02`, MCP SDK v2 `@modelcontextprotocol/server` + `agents/mcp/server` `createMcpHandler`) at `/mcp` using `AsyncLocalStorage<Env>` for request-scoped access to `env.NOTES`.
- Replaced Step 01's `greet` and `get_time` tools with four focused account-notes tools:
  - `list_notes` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`)
  - `get_note` (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`)
  - `create_note` (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`)
  - `delete_note` (`readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: false`)
- Added an unregistered anti-pattern example in `src/bad-tool-example.ts` (`manage_data`) and a side-by-side design comparison in `TOOL_DESIGN_COMPARISON.md`.

## Tool Design Decisions

- **Clear names & descriptions:** Action-specific names (`list_notes`, `get_note`, `create_note`, `delete_note`) and descriptions that state what each tool does, what it returns, and when to call sibling tools.
- **Tight Zod 4 schemas:** All input and output schemas are wrapped in `z.object(...)` with `.trim()`, `.min()`/`.max()`, `.uuid()`, `z.enum(...)` categories (`follow_up`, `pricing`, `general`), bounded integer `limit` (1–50), and `.describe()` on every input parameter.
- **Dual output compatibility:** Every tool returns typed `structuredContent` matching its `outputSchema` **and** a complete serialized JSON payload in `content[0].text` so text-only MCP clients can read all fields.
- **Safety annotations & recoverable errors:** Read tools are marked `readOnlyHint: true`, `delete_note` is marked `destructiveHint: true`, and missing-note or invalid-input errors return `isError: true` with actionable guidance. Non-idempotent `create_note` errors include the generated `noteId` and advise checking `get_note`/`list_notes` before retrying.

## KV Storage Architecture

- **Namespace:** Dedicated Cloudflare Workers KV namespace `NOTES` (ID: `fcf1f968eb9c4f859d876271eb429d66`) bound as `env.NOTES` in `wrangler.jsonc`.
- **Key format:** `note:<UUID>` generated server-side via `crypto.randomUUID()`.
- **Metadata optimization:** `create_note` stores `{ id, title, category, createdAt }` as KV `metadata` (verified within Cloudflare's 1,024-byte limit) alongside the full JSON note value, allowing `list_notes` to read summaries directly from `notesKv.list()` with zero extra `get()` calls in the normal case.

## Issues Discovered and Corrected

1. **Category-filtered pagination & fallback-read boundary:** Early `list_notes` logic could skip unprocessed keys when breaking mid-batch or exhausting a 25-read fallback cap. Fixed by using native KV cursors with `batchLimit = Math.min(remaining, MAX_FALLBACK_READS_PER_CALL - fallbackReads)`, `MAX_KV_LIST_PAGES = 5`, and `MAX_FALLBACK_READS_PER_CALL = 50`, ensuring every fetched key is processed before advancing the cursor.
2. **Schema portability warning:** `z.string().nullable()` (and `z.union([z.string(), z.null()])`) emitted `{"type": ["string", "null"]}`, triggering an MCP Inspector schema portability warning. Fixed by using `z.union([z.string().min(1), z.null()])`, which emits `{"anyOf": [{"type": "string", "minLength": 1}, {"type": "null"}]}` and resolved the Inspector warning.
3. **Claude text-content compatibility:** During live testing, Claude could only read `content[0].text` and could not access `title` and `body` from `structuredContent` alone. Updated `list_notes`, `get_note`, and `create_note` to include the complete serialized JSON payload in `content[0].text` (clearly labeled as untrusted customer data) alongside `structuredContent`.

## Automated, Local, and Cross-Client Testing Results

- **TypeScript (`npm run typecheck`):** Passed with 0 errors.
- **Automated tests (`npm test`):** 11/11 Vitest tests passed in isolated local KV (covering discovery, exclusion of `manage_data`, schemas, annotations, CRUD, category-filtered pagination, 30/55-note legacy fallback pagination, mixed/invalid metadata fallback, input validation, uncertain write recovery, untrusted-data handling, and 10 concurrent creates).
- **Local MCP Inspector (`http://localhost:8787/mcp`):** Completed all 9 verification milestones (tool discovery, fictional note creation, listing/filtering, retrieval, validation rejections, deletion, missing-note recovery, and HTTP 404 on `/`).
- **Claude & ChatGPT live testing:** Each client completed 5 natural-language prompts (retrieving an existing note, creating a fictional note, listing all notes, filtering by category, and deleting the temporary note) plus final verification.
  - Claude retrieved complete note details after the text-content compatibility fix; an immediate post-delete list initially showed a stale read due to KV eventual consistency, and a follow-up check confirmed deletion.
  - ChatGPT retrieved the existing note persisted from earlier testing, confirming shared KV persistence across clients (ChatGPT's execution reports were reviewed; expanded raw tool traces were not independently inspected).
  - Both clients confirmed temporary fictional notes were deleted and the `Demo Karachi Foods` note (`42158279-5c03-4e74-b240-64bf643c720d`) remained intact.
- **Screenshots:** Saved in `step-02-tool-design/claude.png` and `step-02-tool-design/chatgpt.png`.

## Deployment Details

- **Worker:** `learn-mcp-step-02`
- **Live `/mcp` URL:** `https://learn-mcp-step-02.moiduddin990.workers.dev/mcp`
- **Latest Deployment Version ID:** `ded95324-f637-4fbe-a64c-15d9df55613e`
- **KV Binding:** `NOTES` (`fcf1f968eb9c4f859d876271eb429d66`)
- **Step 01 Status:** `https://learn-mcp-step-01.moiduddin990.workers.dev/mcp` remains live and operational.

## Remaining Limitations & Security Risks

- **Public unauthenticated endpoint:** Step 02 has no authentication or tenant isolation (added in Step 04). Anyone with the `/mcp` URL can read, create, and delete fictional notes and consume Cloudflare Free KV daily quotas (1,000 list/write/delete ops/day). **Fictional demo data only.**
- **Annotations are not access control:** `readOnlyHint` and `destructiveHint` are UX hints for clients, not server-side authorization.
- **Untrusted output & prompt injection:** `structuredContent` and JSON serialization in `content[].text` do **not** prevent prompt injection; stored `title` and `body` values remain untrusted data.
- **KV eventual consistency:** Writes and deletes can take up to ~60 seconds to propagate globally across edge locations, and concurrent edits during multi-page pagination can shift page boundaries.
- **Dependency audit:** `npm audit --omit=dev` reports **0** production vulnerabilities; `npm audit` reports **4** high-severity dev-only vulnerabilities (`ws` via `miniflare` / `wrangler` / `@cloudflare/vitest-plugin`), which are not bundled into the deployed Worker.

## Final Self-Grading (Panaversity AI Method)

- **Correctness: 9.2 / 10** (up from 9.0 — verified end-to-end across 11/11 automated tests, local MCP Inspector, deployed Cloudflare Worker, and live Claude & ChatGPT testing; remaining gap is that expanded raw tool traces in ChatGPT were not independently inspected, and direct reading of all required book lessons is still pending).
- **Security & Tenant Isolation (Step 02 scope): 8.5 / 10** (unchanged — Zod 4 validation, annotations, untrusted-data labeling, 0 prod vulnerabilities, and no secrets committed; public `/mcp` endpoint remains open to unauthorized access and quota exhaustion until Step 04).
- **Clarity & Maintainability: 9.2 / 10** (unchanged — clean `AsyncLocalStorage` request scoping, bounded native-KV-cursor pagination, separated `bad-tool-example.ts` and `TOOL_DESIGN_COMPARISON.md`).

## Reflection

- I learned how clear tool descriptions, strict schemas, and annotations help AI models select the correct MCP tools.
- I learned how Cloudflare Workers KV stores persistent data and why eventual consistency matters.
- I discovered that MCP clients may handle structured output differently, so returning useful text content improves compatibility.
