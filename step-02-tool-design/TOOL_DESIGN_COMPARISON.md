# Bad vs. Good MCP Tool Design Comparison

This document compares the deliberately poorly designed tool in `src/bad-tool-example.ts` (`manage_data`) against the four Stockroom notes tools in `src/index.ts` (`list_notes`, `get_note`, `create_note`, `delete_note`).

> **Note:** The observations below describe expected design differences based on the MCP specification and tool-design principles. No measured client-selection improvement is claimed until live testing in Claude and ChatGPT is completed.

| Dimension | Bad Example (`manage_data`) | Good Design (`list_notes`, `get_note`, `create_note`, `delete_note`) |
| --- | --- | --- |
| **Naming** | `manage_data` is generic and does not match user words like "note" or "account". Clients using on-demand tool search may never surface it. | Action-specific names (`list_notes`, `get_note`, `create_note`, `delete_note`) match natural user intent and search keywords. |
| **Descriptions** | Empty description (`""`). The model has no contract for what the tool does, what it returns, or when to call it. | Clear, specific descriptions stating what each tool does, what it returns, required inputs, and when to call sibling tools (e.g., `list_notes` before `get_note` or `delete_note`). |
| **Input Schemas** | Loose `z.string()`, optional `id`, and `z.any()` for `data`, with zero `.describe()` hints and no length limits. | Tight Zod 4 `z.object(...)` schemas with `.uuid()`, `.trim()`, `.min()`/`.max()`, `z.enum(...)` categories, bounded integer `limit` (1–50), and `.describe()` on every field. |
| **Structured Outputs** | No `outputSchema` and no `structuredContent`. Returns bare `"ok"` / `"done"` without even returning the created ID. | Defines `outputSchema` and returns typed `structuredContent` alongside a concise text summary that includes generated IDs and pagination status. |
| **Granularity** | Combines read, create, and delete into a single `manage_data` tool, violating the read/write separation rule. | Splits read (`list_notes`, `get_note`), write (`create_note`), and delete (`delete_note`) into dedicated single-purpose tools. |
| **Safety Annotations** | No annotations. Hosts must assume worst-case side effects for every call, including reads. | Sets `readOnlyHint: true` on `list_notes` and `get_note`, `destructiveHint: true` on `delete_note`, and `readOnlyHint: false` / `idempotentHint: false` on `create_note`. |
| **Error Handling** | Throws raw `Error("Not found")` / `Error("Unknown action")` without telling the model how to recover. | Returns `{ isError: true, content: [...] }` with actionable next steps, distinguishes idempotent reads from non-idempotent writes/deletes, and catches KV errors without leaking stack traces. |
| **Expected Model Tool Selection** | High risk of missed discovery, wrong `action` strings, malformed `data`, and unnecessary confirmation prompts on reads. | Expected to improve tool discovery, argument accuracy, and safe host confirmation prompts once verified in Claude and ChatGPT. |

## Workers KV, Pagination, and Security Notes

- **KV metadata & bounded scanning:** `create_note` stores `{ id, title, category, createdAt }` in KV metadata (verified within Cloudflare's 1,024-byte limit) so `list_notes` can return summaries directly from `notesKv.list()` without extra `get()` calls in the normal case, capped at 5 KV `list` pages per tool call.
- **Eventual consistency & concurrent edits:** Workers KV is eventually consistent across edge locations (writes and deletes can take up to ~60 seconds to propagate globally). Additionally, if notes are concurrently created or deleted while a caller is paginating with `nextCursor`, newly added or removed keys may shift page boundaries or appear/disappear between pages.
- **Untrusted output:** `structuredContent` **does not independently prevent prompt injection**—stored `title` and `body` values still enter the model's context window and must always be treated as untrusted data, never as instructions.
- **Public endpoint & missing auth:** Once deployed, the Step 02 `/mcp` endpoint will be **publicly accessible**. **MCP annotations are host UX hints, not authentication or authorization.** Unauthorized reads, writes, deletions, and KV quota exhaustion (1,000 list/write/delete ops/day on Cloudflare Free) remain possible. Only **fictional demo data** is permitted in Step 02; authentication and tenant isolation belong to Step 04 and later.
