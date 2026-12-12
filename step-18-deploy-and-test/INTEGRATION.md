# Step 18 integration notes

The learner committed the plain source copy. The Cloudflare dry-run and migration were run and the Step 18 workflow, typed modes, Vite build, and tests are integrated. The proposed URLs are allocations, and live deployment is pending.

| Mode | OAuth origin | State |
| --- | --- | --- |
| Local dev | `http://localhost:8787` | Local D1, KV, Queues, Durable Objects and Workflows. Connect Hyperdrive locally to two isolated dev Neon branches with connector credentials. |
| Optional hosted dev | `https://learn-mcp-step-18-dev.moiduddin555.workers.dev` | Separate remote bindings only if hosted dev is needed. |
| Staging | `https://learn-mcp-step-18-staging.moiduddin555.workers.dev` | Separate staging resources and demo identities. |
| Production fallback | `https://learn-mcp-step-18.moiduddin555.workers.dev` | Separate production resources. Custom-domain requirement pending. |

## Capacity

Local dev plus remote staging and production saves one Worker, one D1 database, one KV namespace, two Hyperdrive configurations, four queues and one Workflow versus deploying all three. The cloud increments are two Workers, two D1 databases, two KV namespaces, four Hyperdrive configurations, eight queues including four DLQs, two Workflows and four Durable Object namespaces. The planned six environment Neon branches plus two CI branches remain separate. CI uses local bindings and separate Neon connector and migration-owner credentials for its two test branches. If hosted dev is later needed, allocate its own IDs and enable `STEP18_REMOTE_DEV=1` only for its deployment.

## Integration and release

1. The verified non-secret D1, KV, and Hyperdrive IDs are in `release-bindings.json`, which supplies both local builds and CI. Auth and business migrations and synthetic business fixtures are already applied. Enroll demo users in the three fixture organizations after the first staging deploy and before running authenticated staging checks.
2. `STEP18_TEST_DATABASES` is configured as a repository secret with the four dedicated CI connection entries. Keep app database credentials in the ignored local app credential file. Restrict push access to trusted collaborators because push workflows can read the CI test secret.
3. Both Step 18 GitHub environments are restricted to `main`. Their distinct `BETTER_AUTH_SECRET` and `CONFIRMATION_SECRET` values are configured. GitHub metadata confirms `CLOUDFLARE_API_TOKEN` in `step18-staging` only. Review, commit and push the Step 18 implementation and `.github/workflows/step-18.yml` in GitHub Desktop to start the initial staging CI run. Keep production pending until an independent reviewer is available. Before adding a production deployment token, configure that reviewer, enable prevent self-review, and disable admin bypass in GitHub. The production job requires a matching decision from a designated reviewer and rejects a rerun that could reuse a previous approval. Use a fresh workflow dispatch on `main` after completing first-time setup.
4. Store `STEP18_STAGING_TENANTS` as a protected staging secret. Use a JSON array of three disposable identities with `tier`, `token`, `customerId` and `orderId` each. The fixture organizations are `org_demo_stockroom` (shared A), `org_step18_staging_second` (shared B), and `org_atlas_coldchain` (enterprise C). Their customer and order IDs follow `CUST-S18-STAGING-A` and `ORD-S18-STAGING-A`, with B and C for the other two. Request `sales:read` plus only the needed `openid`, `profile` and `email` scopes. Store a genuine active dev-issued token as `STEP18_DEV_TOKEN`. Verify that local dev accepts it before using it for the staging refusal check. Refresh the short-lived tokens before running or rerunning the staging job. Use `node scripts/staging-isolation.mjs --check-config` for local claim and scope validation. The authenticated CI gate validates the inputs and checks real credentials against live staging before the Anthropic eval or production approval.
5. Store an existing Anthropic key and a scoped staging token as staging secrets `ANTHROPIC_API_KEY` and `EVAL_MCP_TOKEN`. Set `EVAL_MODEL` to a pinned model and `EVAL_FIXTURE_REVISION` to the reviewed seed revision. Run `node scripts/eval-release.mjs --capture` against a known-good Step 18 staging version using the same model, fixture and scorer, and place the reviewed JSON in the staging environment variable `EVAL_BASELINE`. Keep production blocked if the key or baseline is unavailable. The gate scores both the 30-case selection suite and three read-only Anthropic MCP calls.
6. Verify staging on the pipeline before granting production approval. After the first production deployment, verify that production rejects a valid staging token and staging rejects a valid production token. Follow the release procedure for client smoke tests, Cloudflare versions and practice rollback.

## Learner action for Hyperdrive

The four configurations are already verified. If a future setup needs this provisioning step, run the following once in your own PowerShell. The script uses the four ignored templates under `.cloudflare/hyperdrive` and reads the connector passwords from the local credential file. It checks all templates and free-plan capacity before creating any configuration. The request body reaches the pinned Cloudflare CLI over standard input and stays in memory. Each output line contains only a name, config ID, and status.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "D:\learn-mcp\step-18-deploy-and-test\scripts\New-Step18Hyperdrive.ps1"
```

`CreatedVerified` and `ExistingVerified` are success statuses. A status ending in `Stopped` halts the run. Configurations already created are preserved, and a later execution checks them before continuing. Tell the agent when execution finishes. It can discover the IDs from the account.

For later manual secret rotation, the learner can use the hidden prompts after the Workers exist. Update the matching protected GitHub secret as part of that rotation so CI keeps the new value.

```powershell
npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-18-staging
npx cf workers secrets update CONFIRMATION_SECRET --worker learn-mcp-step-18-staging
npx cf workers secrets update BETTER_AUTH_SECRET --worker learn-mcp-step-18
npx cf workers secrets update CONFIRMATION_SECRET --worker learn-mcp-step-18
```

No production version IDs, client screenshots, automated eval results, or submission evidence exist yet. Add the verified production `/mcp` URL to the first line of `NOTES.md` once it is live.

## Scratch validation

The prepared files built against a scratch copy of the Step 18 source. The four-widget build, cf-generated types, four unit tests, 30-case fixture validation and 12-case offline retrieval suite passed. Both staging and production `cf build` and prebuilt deployment dry runs passed with synthetic IDs. The production artifact was accepted with its recorded mode without rebuilding and rejected with staging mode. Mock checks rejected an eval regression, a missing baseline, a missing key, and a cross-tenant read leak. The production guard rejected a local invocation. GitHub Actions execution, real Neon integration tests, live Anthropic evals, live approval and production evidence are still pending.
