Live MCP URL: https://learn-mcp-step-13.moiduddin999.workers.dev/mcp

# Step 13 · Durable sales reports

The Workflow reads sales lines in 500-row pages ordered by date, order ID, and product ID. Each page stores its lines and next cursor in the same tenant-scoped transaction. The saved cursor handles a retry after commit, and the primary key prevents duplicate lines. PostgreSQL computes the monthly, product, and customer totals using exact decimal arithmetic. The full totals stay in Neon, and the status tool returns monthly totals and the top five products and customers after publication.

The Workflow waits up to 24 hours for approval. Cloudflare stores its progress while it waits without using active CPU. The approval tool accepts an explicit request from a company admin or owner. Before updating the report to published, the Workflow locks the report row and reads both memberships from D1. It records a refusal if the starter is no longer a member or the approver no longer has admin authority. Replaying publication cannot update a terminal report.

## Infrastructure and local verification

- **PASS** · The second Cloudflare account had 2 of 10 D1 slots in use before provisioning. Step 13 has its own auth database, KV namespace, import queue, dead-letter queue, and shared and enterprise Hyperdrive configurations with caching disabled.
- **PASS** · The Neon project had 7 of 10 branches. `step-13-dev`, `step-13-test`, and `step-13-prod` use their matching Step 12 branches as parents. No branch slots remain in this project. Migration `0013_sales_reports.sql` passed on both databases in all three branches. Both local and remote D1 migrations passed.
- **PASS** · Both production databases report forced RLS on `sales.reports` and `sales.report_lines` and a connector role with `NOBYPASSRLS`.
- **PASS** · Widget build, typecheck, query tenant-filter checks, and authenticated local MCP Inspector discovery passed. The three focused Workflow tests passed, covering 501 sales lines across pages, a forced transient retry, duplicate publication, cross-company status and approval rejection, approver demotion, and starter removal.
- **PASS** · Full Workers test suite: 89 tests across 9 files.
- Step 13 uses Wrangler 4.172.0 and the Workers Vitest plugin 1.11.0 to support the required UTC compatibility date. The report page limit keeps runs within the free-plan step budget. [Cloudflare Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/)

## Deployment

- **PASS** · `learn-mcp-step-13` deployed with version `735ca585-c8e3-480a-9079-11fe6f372d68`. Wrangler lists the report Workflow, and the Step 12 and Step 13 OAuth metadata endpoints both returned HTTP 200. An unauthenticated Step 13 MCP request returned HTTP 401 with a Bearer challenge.
- The test admins are `alice-step13@stockroom.test` in Stockroom Demo Distributors (shared) and `bob-step13@atlas.test` in Atlas Cold Chain (enterprise). Their passwords are stored in the ignored `.env.test-accounts` file. Both completed OAuth in the scripted live check, and `tools/list` advertised all three report tools.
- **PASS** · The live shared-tier run `1756f65d-3894-480b-b98f-bfdcf4374be6` published its 2026 report with revenue of `1223.50`. The live enterprise run `3221765e-62cd-4876-9ae8-47ad76ba8b30` published with revenue of `0` for the empty period. Both runs hid the summary before approval and refused the other company's status and approval calls.

## Test in Claude and ChatGPT

In Claude, add the `/mcp` URL as a custom connector under **Customize → Connectors**. In ChatGPT, open **Plugins → + → Add custom MCP server**. Use OAuth and a Step 13 test account. Run the following prompts in each client and save screenshots showing the tool calls and results.

### Client evidence

- **PASS · ChatGPT** ([chatgpt.png](chatgpt.png)). The 2026 run `422c907e-8076-41f2-b0c3-b4630d143277` reached `awaiting_approval` with no report exposed. The screenshot shows one successful approval call and a subsequent `published` response with monthly, product and customer totals of `1223.50`. A read-only Neon lookup confirmed the recorded approver and publication at 13:56:33 PKT on December 9, 2026.
- **PASS · Claude** ([claude.png](claude.png)). The 2026 run `72324a53-b1b0-400b-9a3f-8fdf89b4bdcb` reached `awaiting_approval`, received one approval in Claude, and returned `published` in a subsequent status check with total revenue of `1223.50`. A read-only Neon lookup confirmed the recorded approver and publication at 14:24:35 PKT on December 9, 2026.

### Claude text fallback

The original start response put the run ID in `structuredContent.run_id`, while its text referred to “this run ID” without printing it. The raw pre-fix status response similarly returned only “Report is published.” in text. The report tools now include the run ID in text as well as structured content. Status text includes the current step, any failure reason, and the same compact sales summary once published.

A read-only inventory found two additional 2026 runs for Stockroom Demo Distributors awaiting approval: `033add7c-f28c-4d81-ae0f-3053ab36691c` and `8ae2d071-bce9-4f19-a0b6-bc69888019d0`. Neither had a recorded approver or publication timestamp. Both were left untouched.

**PASS · Raw MCP regression and live check.** Typecheck and the focused Workers integration test passed. Step 13 version `eb0e51a1-42a4-44d6-95f9-4f646b68cbdf` returned the same UUID in text and structured content for start, approval, and published status on a new 2027 test run, `f4ca962c-cc50-4be1-81b3-fd32fc7d2b22`. The existing published ChatGPT run also returned its complete compact summary in status text.

For a nonempty 2026 report, use Alice.

1. “Start a sales report for 2026. Show me the run ID. Wait for my approval before publishing.”
2. “Check that run. Tell me when it is awaiting approval.”
3. “Approve run [run ID], then check its status and show the published revenue and breakdowns.” If using separate accounts, approve while connected as an admin and check status again as the starter.
4. In a separate test session for the other company, ask to check and approve the same run ID. Both calls should return a company-scoped not-found error.

## Inspect a run in Cloudflare

Select the second Cloudflare account and open **Workers & Pages → Workflows → learn-mcp-step-13-generate-sales-report**. Open the instance by its run ID. Check the individual sales-page steps, the approval wait, and the publish step. The platform can report a completed execution for a business outcome such as refusal or expiry. Read `get_report_status` for that outcome.

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:

## Reflection

I learned how Workflows manage durable, multi-step background jobs.
Understanding report status, approval and publication was challenging, so I followed report runs through their lifecycle.
I will explore workflow retry strategies and durable execution.
