[Live MCP endpoint](https://learn-mcp-step-14.moiduddin999.workers.dev/mcp)

## Deployment and isolation

The Step 13 Neon project was at 10 of 10 branches. Step 14 has its own free Neon project with `step-14`, `step-14-dev` and `step-14-test` branches. Each branch has separate shared and enterprise databases. All six have the Step 14 migration and the canonical Stockroom fixtures, including 45 demo orders, nine product embeddings and eight policy passages per database. Two OAuth test accounts were provisioned for the live shared and enterprise companies. Credentials are in the ignored local `.env.test-accounts` file.

The Worker has its own D1, KV, import and dead-letter queues, Workflow and two production Hyperdrive bindings. Both Hyperdrive configurations report caching disabled. The report accepts one to five inclusive calendar years. A range over one year requires starter confirmation before any sales rows are read, and admin approval still gates publication.

## Verification

| Check | Result |
| --- | --- |
| D1 local and remote migrations, Neon migrations and seed | PASS |
| `npm run typecheck`, `npm run build:widgets`, tenant SQL filter check | PASS |
| `npm test` in the Workers runtime | PASS, 92 tests across 10 files |
| Authenticated local MCP Inspector `tools/list` with HTTP and the modern protocol | PASS |
| Live MCP Tasks discovery, handle, confirmation, approval and result | PASS for both shared and enterprise companies |
| Live cross-tenant `tasks/get`, `tasks/update` and `tasks/cancel` rejection | PASS |
| Workflow termination on cancellation | PASS in Workers-runtime tests and confirmed live in Cloudflare |
| Starter removal during confirmation | PASS in Workers-runtime tests |
| Live task cancellation and text fallback start, approval and published status | PASS |
| TaskStatus widget build and live resource registration | PASS |
| Claude.ai in Chrome | PASS. OAuth connector available. Fallback start, manager-approval progress, explicit approval, result retrieval and embedded TaskStatus all observed. Published 2025 revenue was 31,451.50. |
| ChatGPT in Chrome | PASS. OAuth connected. Fallback start, manager-approval progress, explicit approval, result retrieval and embedded TaskStatus all observed. Published 2025 revenue was 31,451.50. |
| Native task controls in the tested clients | Unavailable. Both `generate_sales_report` calls returned the server message that the client did not advertise Tasks. Native task polling, elicitation and cancellation were unavailable in these sessions. The server-side cancellation and termination pass is recorded above. |

## Client support checked December 9, 2026

- **Claude.** The signed-in Claude.ai session in Chrome used the connected Step 14 plugin and the one-year fallback. Anthropic announced Tasks and elicitation for Pro, Max and Ultra, with Team and Enterprise rolling out. [Anthropic announcement](https://claude.com/resources/articles/skills-over-mcp-tasks-and-more)
- **ChatGPT.** The signed-in Chrome session used the connected Step 14 OAuth plugin and the one-year fallback, consistent with the client matrix. [MCP extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix)
- **Protocol verification.** `tasks/get` returns the saved result inline after completion. `tasks/update` fulfills the task elicitation, and the Workflow checks the starter's current membership again before reading data. [MCP Tasks specification](https://modelcontextprotocol.github.io/ext-tasks/specification/2026-07-28/tasks.html)

## Client testing prompts

1. Tasks-capable Claude. “Use Stockroom Step 14 to start a 2025–2026 sales report. Show the confirmation form and wait for me to answer.” After confirming, check for the manager-approval stage, explicitly approve with the same company’s admin, and verify the published totals.
2. Tasks-capable Claude. “Start another 2025–2026 sales report and cancel the task while it is waiting for confirmation.” Verify the task is cancelled and the Workflow instance is terminated.
3. ChatGPT or Claude fallback. “Use Stockroom Step 14 to start a 2025 sales report and open its status widget. Wait for me to approve publication.” Then say “Approve this report and refresh the status widget.” Verify the running stage, final totals and readable text.

## Browser evidence and submission

- [Claude conversation](https://claude.ai/chat/651e9a01-a968-42af-8828-dc78f81ad985) · [full-page capture](claude.png) · [Tasks capability response](claude-tasks-support.png). Chrome’s full-page capture repeats part of Claude’s scrollable transcript. The extra screenshot preserves the initial request and the fallback response.
- [ChatGPT conversation](https://chatgpt.com/c/6b193276-0188-83e8-af93-be102720eea9) · [full-page capture](chatgpt.png). The transcript includes the waiting stage, explicit approval and the published report.
- Verified the captures show the Step 14 reports and the embedded result with the expected total. Credential files are Git-ignored. The code and evidence are ready for learner review. The Git commit, tag, push and submission form remain pending.

## Reflection

I learned how a task handle can track durable work while leaving the Workflow responsible for execution and approval.
The hardest part was aligning the stateless HTTP headers and task response shapes. I checked both with authenticated protocol calls.
I will next test how each client presents a task that is still running after the original chat closes.
