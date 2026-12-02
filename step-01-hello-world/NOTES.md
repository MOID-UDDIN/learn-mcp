**Live MCP URL:** https://learn-mcp-step-01.moiduddin990.workers.dev/mcp

# Step 01: Hello World — Stockroom Minimal Remote MCP Server

## Overview & Architecture

This is Stockroom's minimal remote MCP server (`learn-mcp-step-01`), built in TypeScript 7 on Cloudflare Workers using Streamable HTTP at `/mcp` (no authentication or database yet).

- **Stateless handler:** `createMcpHandler` from `agents/mcp/server` is created once at module scope.
- **Per-request server:** `createServer()` builds a fresh `McpServer` (`@modelcontextprotocol/server@2.4.0`) and registers both tools on every `/mcp` request, keeping zero request state in module scope.
- **Worker config:** `wrangler.jsonc` sets `compatibility_date` to `2026-12-02` (UTC) with no `nodejs_compat` flag (Node.js compatibility is enabled by default from `2026-08-04` onward).

## Tools

All input and output schemas use Zod 4 wrapped in `z.object(...)`, return both `content` (text) and `structuredContent`, and include `annotations: { readOnlyHint: true }`.

1. **`greet`**
   - **Input:** `{ name: string }` (required, trimmed, 1–100 characters).
   - **Output:** `{ greeting: string }` (e.g., `"Hello, Ali! Welcome to Stockroom."`).
2. **`get_time`**
   - **Input:** `{ timezone?: string }` (optional IANA timezone; defaults to `"UTC"`).
   - **Output:** `{ timezone: string, utcIsoTime: string, formattedTime: string }`.
   - **Invalid timezone handling:** Catches `RangeError` from `Intl.DateTimeFormat` and returns a recoverable MCP tool error (`isError: true`) with example valid IANA timezones.

## How to Install, Run, and Type-Check

Run all commands inside `step-01-hello-world/`:

```bash
npm install
npm run typecheck   # runs: wrangler types && tsc (TypeScript 7 noEmit, passed with 0 errors)
npm run dev         # starts local Worker at http://localhost:8787/mcp
```

## Testing Results

### 1. MCP Inspector (Local & Live)
Tested with `npx @modelcontextprotocol/inspector@2.17.0` over Streamable HTTP against both `http://localhost:8787/mcp` and `https://learn-mcp-step-01.moiduddin990.workers.dev/mcp`:
- `tools/list` discovered both `greet` and `get_time`.
- `greet` returned `"Hello, Ali! Welcome to Stockroom."` for `"Ali"` and rejected whitespace-only input (`"Name must not be empty."`).
- `get_time` returned the correct time for default `UTC`, `Asia/Karachi`, and `America/New_York`, and returned `isError: true` for invalid timezone `"Mars/Phobos"`.
- Visiting the live root URL (`https://learn-mcp-step-01.moiduddin990.workers.dev/`) displayed `"Not found"`.

### 2. Automated Concurrency Test (Vitest + `@cloudflare/vitest-plugin`)
```bash
npm test
```
- **Result:** `1 passed` test file (`1 passed` test) in the Cloudflare Workers runtime (`vitest@5.1.2`, `@cloudflare/vitest-plugin@1.10.2`).
- **20/20 concurrent requests:** Sent 20 concurrent `tools/call` requests (`User-1` through `User-20`) via `Promise.all`. All 20 returned HTTP `200`, `jsonrpc: "2.0"`, exact matching `id`, and exact matching greeting strings without state leakage.

### 3. MCP `2026-07-28` Stateless Protocol & Legacy Compatibility
- **Modern `2026-07-28` path:** Verified in `test/index.test.ts` using `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method: tools/call`, `Mcp-Name: greet`, and SDK `_meta` constants (`PROTOCOL_VERSION_META_KEY`, `CLIENT_INFO_META_KEY`, `CLIENT_CAPABILITIES_META_KEY`), succeeding with **no** `initialize` handshake and **no** `mcp-session-id` header.
- **Legacy `2025-11-25` compatibility:** `@modelcontextprotocol/inspector@2.17.0` connects using the `2025-11-25` `initialize` handshake; `createMcpHandler` handles this automatically via its built-in stateless legacy fallback using the same `createServer()` factory.

## Deployment & Client Integration

```bash
npm run deploy      # deploys Worker learn-mcp-step-01 to Cloudflare
```

- **Deployed Worker:** `learn-mcp-step-01` (Version ID: `7e829a48-b1b9-4e0b-a9cb-06046b09a4a8`)
- **Live `/mcp` endpoint:** `https://learn-mcp-step-01.moiduddin990.workers.dev/mcp`
- **Claude Free (`claude.png`):** Added via **Customize → Connectors**; both `greet` and `get_time` ran via the Stockroom integration, with integration usage visible.
- **ChatGPT (`chatgpt.png`):** Added as a custom MCP server; ChatGPT displayed successful results for both `greet` and `get_time`, though the expanded tool-call trace was not accessible.

## Security Audit & Readiness Notes

- **Production dependencies (`npm audit --omit=dev`):** `0` known vulnerabilities across 56 production packages.
- **Development dependencies (`npm audit`):** `4` high-severity entries remain, all tracing to `ws` (`8.0.0 - 8.22.2`, `GHSA-37g9-w4hg-h9qr`) via `wrangler` / `@cloudflare/vitest-plugin` → `miniflare` → `ws`. These affect local dev/test tooling only and are not bundled into the deployed Worker; no non-breaking upstream fix is available yet (`npm audit fix --force` was not run).
- **Step 00 readiness status:** Checks 3–7 were reviewed with learning assistance and have not been independently passed.

## Reflection

- **What I learned:** I learned how to build a stateless MCP server, test its tools using MCP Inspector, deploy it to Cloudflare Workers, and connect it to Claude and ChatGPT.
- **What was hard and how I got past it:** I encountered HTTP 403 and 400 errors during automated concurrency testing. With AI coding assistance, I identified the missing HTTP headers and incorrect MCP metadata keys. After correcting them, all 20 concurrent requests passed successfully.
- **What I will learn next on my own:** I will strengthen my understanding of TypeScript, Zod validation, HTTP requests, MCP SDK v2, and stateless server architecture before moving further into the bootcamp.
