https://learn-mcp-step-17.moiduddin555.workers.dev/mcp

# Step 17 notes

## Deployment and isolation

- Live Worker version is fab13c27-fa0d-4ea0-9ad9-4f23ba6d633b. This version includes the approved chart-tool descriptions. Post-deployment authenticated OAuth/MCP checks passed for Stockroom Demo Distributors (shared) and Atlas Cold-Chain Wholesale (enterprise). Each returned HTTP 200 and five rows on its first order page.
- Step 17 has dedicated D1 auth, KV, two queues and two dead-letter queues, a Workflow, and two Hyperdrive configurations with caching disabled. Earlier deployments were preserved.
- The Step 16 Neon project was at its ten-branch limit. With approval, both databases were copied into the new Free-plan Step 17 project in AWS Singapore. Its default branch is production, with separate step-17, step-17-dev and step-17-test branches. Source and destination matched for forced RLS, policies, role memberships, application ACLs, tenant routing, and seeded order counts. Neon retained control of its two public default ACL entries. The new D1 database retained both demo identities and memberships. Sessions and OAuth tokens were excluded.

## Verification

- Final typecheck, all 102 Workers integration tests across 11 files (including tenant isolation), four Workers-runtime unit tests, the six approved architecture checks, and the 30-case fixture validation passed locally.Fixture validation made no API requests.
- The deliberate runtime driver import failed the architecture checker with the following output. The import was reverted, and the restored source passed again.

      Rule 2 violation at src/index.ts:1

- The push workflow uses the encrypted STEP17_TEST_DATABASES secret for the isolated test branch. The secret was verified on the fork. The learner pushed main. Run #1 failed typecheck before reaching the database-backed test step. Stage the task-status schema move separately from the rule 5 change.

## Zero-cost client evals

- No Anthropic API key was available and no credits were purchased. The choice-only and live API eval commands are implemented. The bootcamp's zero-cost path uses the live client interfaces and records the observable tool, arguments and widget.
- ChatGPT completed all 30 cases with 24 passes and six failures. Fresh runs resolved the 23 previously unverified cases without logging raw arguments. Cases 15, 20–22 and 24 made additional calls, and case 29 returned the expected missing-report error without the Task Status widget. Case 30 returned the expected missing-import error. The original first-pass observations and scores are preserved. [Argument evidence](evals/chatgpt-argument-evidence.jsonl)
- Claude completed all 30 cases with 20 passes and ten failures. Cases 01–06 selected Answer Business Question for chart prompts. This persisted after the approved title and server instruction, and no further tool wording changed during verification. Cases 13–14 produced no Stockroom result, case 20 produced a partial-period average, and case 29 returned the expected error without the Task Status widget. Both clients returned zero rows for Q1 2026. Claude's original 2025 figure came from a second unbounded query. [Manual results](evals/manual-results.md)
- The main captures show ChatGPT's populated Sales Summary widget in case 02 and Claude's populated orders widget from a separate smoke check. Account navigation is cropped out. Both files are readable PNGs. Earlier captures remain in evals/. [ChatGPT](chatgpt.png) · [Claude](claude.png)

The resumed ChatGPT verification used deployment 66559fb4-8762-47a9-9a6b-d91210d7b709 with the temporary fixture-match binding. The matcher ran after authorization for requests carrying the OpenAI MCP user agent. The saved evidence has no raw arguments, account identifiers or response bodies. Normal deployment 151165c6-9df7-41c2-a105-3fa26055330b restored the standard configuration without the binding, and the live tail was stopped.

## Observability evidence

- In Cloudflare Events, the filtered get_report_status record at 20:37:47.240 PKT links directly to trace 725bf28902e0e3259e6f268f7517d483. Its root identifies openai-mcp/1.0.0, and the timeline contains tenant database spans. The accompanying audit log records the expected refusal. The trace and filtered logs are saved as evals/cloudflare-case-29-trace.png and evals/cloudflare-audit-logs.png. Raw tool arguments are excluded from audit logs.
- The earlier Cloudflare metrics capture showed 379 invocations and zero runtime errors in its 24-hour window. Wrangler live tail separately recorded three sanitized events. Its stored-telemetry API returned HTTP 403 with Wrangler OAuth, while the signed-in dashboard provided log and trace access on the Free plan.

## GitHub Actions

Run #1 for main at 22032ec failed. Dependency installation passed. Typecheck failed because the generated Worker types lacked the expected auth bindings and inferred the deployed URL as a literal where the tests use localhost. GitHub skipped fixture validation, Workers unit tests, architecture enforcement, and the integration and tenant-isolation suite. There is no passing CI screenshot for this run. [GitHub Actions job](https://github.com/MOID-UDDIN/learn-mcp/actions/runs/48648036675/job/149515473508)

Run #2 for main at 2fa3967 failed after 7m 38s. Dependency installation, typecheck, all 30 eval fixtures, Workers unit tests, ripgrep installation, and architecture enforcement passed. The Workers integration and tenant-isolation job step failed with exit code 1. GitHub annotated a 60-second timeout at test/imports.test.ts:294 in the test that refuses remaining batches after a user is removed mid-import. [GitHub Actions job](https://github.com/MOID-UDDIN/learn-mcp/actions/runs/48653650142/job/149535484406)

Run #2 logged successful enqueueing before the timeout. The membership-removal fixture then ran the consumer with a 50-row first batch, which can issue 200 sequential per-row SQL statements against Neon. The same fixture also queued both batches for automatic delivery, so a second consumer could race the test's manual delivery and D1 membership deletion. The logs do not isolate a specific database disconnect or confirm a competing delivery. The test now seeds the queued import and feeds the real consumer two one-row batches in a fixed order around the D1 deletion. It verifies the refusal reason, both acknowledgments, and exactly one committed order. The 60-second timeout and production code are unchanged. The focused test passed three consecutive runs on Ubuntu 24.04 with Node 24. The full Ubuntu suite passed all 102 tests across 11 files, including the six tests in the tenant-isolation suite. The membership-removal test took 6.4 seconds in that run. Typecheck and architecture enforcement passed locally.

Run #3 for main at 4b4cba9 passed in 6m 37s. GitHub confirmed dependency installation, typecheck, all 30 eval fixtures, all four unit tests, architecture enforcement, and all 102 Workers integration tests across 11 files, including tenant isolation. [GitHub Actions job](https://github.com/MOID-UDDIN/learn-mcp/actions/runs/48757499584/job/149888602262) · [Passing CI screenshot](evals/github-ci.png)

## Submission readiness

- **Verified:** The fork's remote main at 4b4cba9 includes the current upstream main at 923eb7d. The Step 17 files, CI workflow, both client screenshots, and correlated Cloudflare trace are on the pushed commit. The Step 17 tree tracks example environment files and no local environment or key files.
- **Verified:** The live MCP endpoint responds with HTTP 401 to an unauthenticated request. The recorded authenticated runs cover both clients, with 30 of 30 manual cases scored per client under the zero-cost alternative. The deliberate architecture violation is recorded above. This file starts with the live MCP URL.
- **Outstanding:** Include the new CI screenshot and these notes in the fork. The learner reflection is pending, the remote step-17-done tag is absent, and submission-form completion is unverified.

Technical verification passed. Submission is pending the learner items above.

## Reflection

I learned the difference between automated tests, model behavior evals, CI and production observability.
Client tool-selection failures and CI errors were challenging, so I worked through eval evidence and deterministic integration-test fixes.
I will study automated evaluation, distributed tracing and reliable CI pipelines independently.
