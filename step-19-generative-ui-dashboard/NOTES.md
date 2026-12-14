https://learn-mcp-step-19.moiduddin555.workers.dev/mcp

# Stockroom Step 19

## Dashboard

The monthly-sales-review skill maps ten intents to tools and widgets. Managers can combine KPI cards, a chart, and a table in one dashboard call. Operational requests use the orders table, the fixed order form, the caller's Durable Object draft, import progress from the queued job's database record, or Workflow report status. The dashboard uses the company from the verified token and existing Postgres RLS. That call returns exact full-period totals alongside at most 24 grouped rows and accepts only the three approved panel types. The fixed order form keeps the existing confirmation flow.

The dashboard shows recorded sales. A forecast request needs a forecast source or agreed modeling assumption.

## Local checks

All 126 Workers-runtime regression tests passed across 11 files on December 14, including all three Workflow tests, six UserState tests, and twenty dashboard evaluation cases. All six unit tests passed separately. The default npm test command gives the Workflow and UserState suites their own Vitest processes so they have independent Worker-pool lifecycles. All existing assertions remain in the suite. A separate local Workflow smoke test also checked cross-tenant denial, explicit approval, and publication.

The source passed widget bundling, Vite's local Worker build, typechecking, and the query filter audit. MCP Inspector passed authenticated tool discovery, dashboard resource retrieval, and a dashboard call. An independent localhost check authenticated two tenants with overlapping periods and different orders. Each saw its own order, and the server rejected caller-supplied company IDs, arbitrary panel types, and reversed dates.

Use disposable loopback Postgres instances with pgvector and separate connector and owner credentials. Copy the placeholder files into the ignored local files. Apply the Postgres migrations with TARGET_ENV=test and npm run db:migrate:all. Apply the D1 migrations through cf with --local. The local Worker uses simulated Cloudflare bindings and a test embedder. Use npm run test:unit, npm test, npm run build:widgets, npm run typecheck, and MCP Inspector against the local endpoint.

Generate the twenty test prompts per client with npm run eval:dashboard -- claude or npm run eval:dashboard -- chatgpt. Set STEP19_EVAL_FIXTURES to a local JSON file with import_id and run_id for import/report cases. Record one observation per case with client, id, tool, widget, rendered, unexpectedMutation, and the observed panels and breakdown where relevant. Pass the observation JSON path as the next argument to score. The twenty cases passed locally with explicit tool selection, including expected widget links, accepted tool arguments, and the dashboard panels and date filters. Client evidence and scoring are recorded in Final manual evaluation below.

## Live deployment and verification

- **MCP Name:** Stockroom Step 19
- **Worker:** `learn-mcp-step-19` (Version ID `73789da8-8f74-4e43-8a63-759e14796199` / `21a696b2-9482-46d4-89a6-54acd901defa`), deployed December 14, 2026 to `https://learn-mcp-step-19.moiduddin555.workers.dev`.
- **Isolated Step 19 resources:**
  - Neon project `learn-mcp-step-19` (`morning-wind-06671663`, `aws-ap-southeast-1`) with `main` (shared) and `enterprise` branches, 18 migrations applied, `stockroom_connector` (`rolbypassrls = false`), synthetic release fixtures seeded, and Workers AI `bge-m3` embeddings generated (`org_demo_stockroom`: 8 policy passages, 9 product descriptions; `org_atlas_coldchain`: 6 policy passages, 10 product descriptions).
  - Hyperdrive: `learn-mcp-step-19-shared` (`a8201db22d3b4fd6924538a7f000a9b7`, caching disabled) and `learn-mcp-step-19-enterprise` (`c8bcd593f7d54bfcb36490981f0b777c`, caching disabled).
  - D1: `learn-mcp-step-19-auth` (`6c1c409b-8ad5-43ae-9436-8df173614998`), 2 migrations applied and 3 organizations seeded.
  - KV: `learn-mcp-step-19-settings` (`e17d5dde93f94c7da7316bda41ed1141`).
  - Queues: `learn-mcp-step-19-order-imports`, `learn-mcp-step-19-order-imports-dlq`, `learn-mcp-step-19-events`, `learn-mcp-step-19-events-dlq`.
- **Live verification:**
  - Anonymous `POST /mcp` returned HTTP `401`; `/.well-known/oauth-protected-resource` returned `https://learn-mcp-step-19.moiduddin555.workers.dev/mcp`.
  - Two synthetic OAuth PKCE users completed sign-up, consent, and token exchange.
  - `tools/list` returned 30 tools including `get_sales_dashboard`; `resources/list` returned all 6 `ui://stockroom/*.html` widgets (`dashboard.html` bundled at 907,625 bytes).
  - `get_sales_dashboard` succeeded (`isError: false`), invalid panel types were rejected, and Tenant B observed `0` orders (tenant isolation verified).
- **Pre-deploy capacity recheck:** Account-wide Hyperdrive rate dropped from ~121,528/day to 98–113 queries / 5 min (~29,664/day across `13:40–13:55Z`), with 27,809 queries remaining in the UTC day (`72,191 / 100,000`).

## Free-tier capacity and query usage

| Service | Observed inventory | Step 19 requirement |
| --- | --- | --- |
| Workers | 3 deployed. Supplied dashboard snapshot showed 1,385/100,000 daily requests and 37,762/200,000 observability events. | 1 |
| Hyperdrive | 8/10 configurations and 65,613/100,000 queries in the UTC day at the latest check | 2 configs with query caching disabled |
| D1 | 4/10 databases, 1.34 MB/5 GB, 6.71k/5M reads and 0/100k writes that day | 1 auth database |
| KV | 4 namespaces, 551 B stored | 1 settings namespace |
| Durable Objects | 7 classes, 200.7 kB of SQLite storage | 3 SQLite classes |
| Queues | 16 queues, 2,118/10,000 operations that day | 2 job queues and their 2 dead-letter queues |
| Workflows | 3 report Workflows in the refreshed list | 1 report Workflow |
| Cron | 3/5 entries across the deployed Workers | 1 outbox recovery trigger |
| Workers AI | 0/10,000 neurons that day | 1 existing-account AI binding for semantic search |
| Neon | 9 projects listed. Step 18 has 7/10 branches and 48.52 MB of storage. Organization-wide usage was 0.87 GB and 112.31 CU-hours since December 1. The seven Step 18 branches accounted for approximately 22.45/100 CU-hours. Both staging computes were active at 0.25 CU and together accounted for 21.95 CU-hours. | 1 dedicated Free project with 2 isolated branches and compute endpoints |

The separate rolling 24-hour Hyperdrive view showed 92.17k queries for Step 18 staging shared, 3.46k for staging enterprise, and roughly 27.54k across Steps 16 and 17. The Step 18 production configs showed zero. A later rolling view for staging shared showed 90.01k total, including 53.62k classified as Transaction, 18.25k as Cache disabled, and 18.14k as Uncacheable, with 21 errors. Transactions were about 60% of that origin’s measured statements. Exact attribution within that origin requires matching query time buckets with cron, queue, webhook, and foreground traffic.

Step 19 sends order events after the SQL commit and retains the outbox when the send fails. Its per-company sweep runs every 30 minutes in production and reuses the shared tenant transaction for the shared outbox. With two shared organizations and one enterprise organization, the idle sweep is approximately 1,056 Hyperdrive statements a day. At 0.25 CU and five minutes to suspend, 48 daily sweeps across two otherwise idle Neon endpoints would use about 2 CU-hours per day before foreground traffic. The webhook alarm checks every two minutes while a subscription is active, with a near-immediate wake on publish. Report polling has four backed-off attempts and skips hidden widgets. Import refresh is explicit. Recovery and background delivery keep their existing tenant and authorization checks.

The latest December 14 audit found 34,387 queries left in the current UTC day and two free configuration slots. Existing origins accounted for about 121,230 queries in the separate rolling 24-hour view, including about 90,210 from Step 18 staging shared. Steps 16 and 17 accounted for about 27,560 combined and Step 18 staging enterprise for about 3,460. Existing traffic needs to fit within 90,000 per UTC day to reserve the Step 19 budget. This was a predeployment snapshot. Step 19 later deployed with a dedicated Free Neon project. Step 18’s active staging computes already draw from a shared project budget. Recreate the synthetic seed and schema in the new project from the copied migrations, following the isolation precedent documented in Step 18. The learner will enter fresh production secrets and run Hyperdrive creation with the isolated origins in their own terminal as required by the bootcamp.

The conservative Step 19 budget is 10,000 Hyperdrive statements per UTC day for an initial deployment with three organizations, one continuously active webhook subscription, and up to 200 dashboard or status reads at eight statements each. The allowance covers about 1,056 recovery-sweep statements, up to 5,760 regular alarm-poll statements, 1,600 read statements, and about 1,584 for publish wakes, retries and other activity. Extra subscriptions and write-heavy activity require a new estimate. This is a release allowance based on observed code paths, with no application quota change.

## Step 18 staging traffic review

Staging's Workers logs recorded 31 service.scheduled_run entries in the sampled hour. The webhook retry message returned no matches in the sampled hour. This search cannot establish whether active subscriptions exist. The deployed Events API has no subscription inventory. Its owner-scoped unsubscribe operation requires the original event name and HTTPS destination plus explicit confirmation. The lease defaults to one hour and expires after no more than 24 hours unless renewed. No obsolete subscription could be identified and no subscription was stopped.

At two shared companies and one enterprise company, the two-minute sweep accounts for approximately 21,600 Hyperdrive statements per day, even with empty outboxes. Every active webhook subscription adds up to roughly 23,040 regular statements per day at the 30-second idle cadence. Open report-status widgets also query every five seconds, including while a report awaits approval. Their current contribution was not measured.

Review draft: [Step 18 staging Hyperdrive patch](step18-staging-hyperdrive-review.patch). It dispatches newly committed staging order events immediately and keeps a 30-minute outbox recovery sweep. It reuses the shared tenant transaction for the routing lookup and shared outbox scan. The patch's expected reduction is about 20,544 scheduled statements per day under the same three-company assumption. The longest nominal fallback delay grows from two to thirty minutes when the immediate enqueue fails. The draft passed a patch applicability check and has not been applied or deployed. The modeled savings alone would leave approximately 100,700 statements per rolling 24 hours at the last observed load. More measured reduction is needed for 90,000 per UTC day, with 80,000 preferred. This was the predeployment assessment. See the live deployment evidence above for the later capacity recheck.


## Final manual evaluation

The saved observations score **19/20 for Claude** and **18/20 for ChatGPT** against the original strict rubric. Those records preserve the original attempts. The follow-up evidence verifies the three remaining dashboard invocations and their native empty states. It does not establish a new strict 20/20 score for either client.

| Evidence | Observed result |
| --- | --- |
| [Claude original](claude.png) and [ChatGPT original](chatgpt.png) | Native dashboard, order, draft, import and report widgets. The import fixture shows one rejected row. The report fixture is awaiting approval. |
| [Claude earlier retest](claude-retest.png) | Monthly and product dashboard empty states. The session paused on its usage limit. |
| [ChatGPT earlier retest](chatgpt-retest.png) | The first two trend cases used the legacy chart, with blank widget containers visible. |
| [ChatGPT trend-01](chatgpt-trend-01.png) | Original prompt retried. The native monthly dashboard rendered the January–June empty state. The screenshot and logs leave the exact panel arguments unverified. |
| [ChatGPT trend-02](chatgpt-trend-02.png) | Original prompt retried. The native monthly dashboard rendered the July–November empty state. ChatGPT's summary reports chart and table, while the rubric expects chart only. The exact panel arguments remain unverified. |
| [Claude product-02](claude-product-02.png) | **Assisted retry.** The follow-up explicitly requested the interactive dashboard and product revenue table. The native widget rendered the Q1 product empty state. The original attempt remains a fail in the strict score. |

Cloudflare Workers audit logs for December 14, 16:15–18:56 UTC returned 26 tool calls, including 11 completed dashboard calls, two legacy chart calls, five import-status calls and five report-status calls. On live version `5d515196-d2a1-4d9d-b578-62f563ded666`, completed `show_sales_dashboard` calls at **17:21:23**, **17:22:08** and **18:51:46 UTC** match the screenshot windows for the two ChatGPT retries and the assisted Claude retry, respectively. The logs record tool, outcome, time and version. Client identity, arguments and widget rendering are assessed from the available client evidence.

A read-only Neon query independently confirmed zero demo-company orders from January through November 2026. The correct native result for these periods is the widget's empty state.


## Antigravity checkpoint review

The dashboard tool now explicitly describes short-period trends and revenue rankings as its default use cases. The legacy chart tool is positioned for existing widget refreshes and periods longer than 366 days. Typecheck and the 62 affected widget and tool regression tests passed.

Formal scoring of the existing observation file returned 19/20 for Claude (product-02 remaining) and 18/20 for ChatGPT (trend-01 and trend-02 remaining). All four screenshots opened. The original captures show native dashboard, import and report widgets, while the retest captures only partially corroborate individual recorded cases. In particular, the ChatGPT retest reports successful execution while showing blank chart cards for the first two prompts and identifies the legacy SalesChart for both. Scores describe the recorded observations.

A read-only query against the Step 19 shared Neon branch confirmed zero orders for the demo company in January–November 2026 and one order on December 12. The earlier seed covers 2025. Public OAuth resource discovery verified the existing MCP URL. A fresh authenticated CLI smoke test was blocked by HTTP 403 during sign-in. Deployment of the latest intent metadata was not executed because the approval request was rejected.

## Intent-selection fix deployment

Cloudflare shows Worker version `5d515196-d2a1-4d9d-b578-62f563ded666` serving 100% of traffic. The existing MCP URL returned HTTP 200 for OAuth resource discovery and HTTP 401 for an anonymous MCP request. The same-origin form sign-in returned HTTP 303 with a session cookie. Using the existing public OAuth client and test account, an authenticated MCP tool listing returned the revised dashboard and legacy chart descriptions. One read-only dashboard call returned one December 2026 order for USD 10.00.

Cloudflare reported authentication error 10000 while updating the Workflow trigger configuration. A separate Cloudflare read confirmed that the existing report Workflow remains attached to learn-mcp-step-19 with the GenerateSalesReport class. The update was limited to the existing Worker.

## Reflection

- I learned how generative UI selects dashboard components based on user intent and live database data.
- The hardest part was managing Hyperdrive free-tier limits and correcting tool selection through testing and optimization.
- Next, I will learn how to improve MCP application reliability, performance, and production deployment.
