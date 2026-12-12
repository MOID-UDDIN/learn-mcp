# Step 18 release procedure

1. Assign a release version and record the Git SHA. Apply additive migrations to the correct staging branch using migration-owner credentials. Check each migration against the current and candidate Worker versions. Contract schema only after the rollback window and after every active version stops using the old fields.
2. Require CI checks on every push. After passing checks on main, build each target mode, run prebuilt dry runs, and retain immutable per-mode build artifacts with SHA-256 digests and commit identity. Recheck the digest and mode before each deploy.
3. Deploy the approved staging artifact. Verify OAuth discovery, authenticated tools/list, a seeded read, tenant isolation across shared and enterprise data, and environment-specific token rejection. Run the automated eval using the protected staging secret. Compare against a reviewed baseline with the same model, prompts, fixture data and scoring. A missing key or baseline, failed check or lower pass rate blocks production.
4. Review staging evidence and approve the protected GitHub production environment using a designated reviewer. Restrict deployment to main, prevent self-approval, and serialize production releases. Verify the environment protection in GitHub before adding production credentials.
5. Apply compatible production migrations after approval. Deploy the verified production artifact. Where supported, release to a small percentage, then increase only after the smoke checks pass and logs and metrics stay within the release thresholds. Record both Worker version IDs and the traffic split. For a first deploy, establish a known-good version before rehearsing rollback.
6. Smoke-test OAuth, MCP tools/list, an authenticated seeded read, tenant isolation and the widgets in all target clients. Use request IDs to correlate structured logs and traces. Compare request count, error rate, latency, CPU and queue failure indicators with the previous interval. Confirm audit records omit credentials and raw sensitive input.
7. Roll back immediately on tenant disclosure, broken authentication, data-integrity failure, unexpected write behavior or a sustained error increase. Select the recorded last-good version through Cloudflare versions and verify bindings and schema compatibility before deploying it. Re-run the smoke checks, record before-and-after version IDs and metrics, and inspect queued work for actions that already ran. Database writes require their own recovery procedure.

## Evidence still pending

Record the run URL, staging checks, eval baseline and candidate scores, approval, version IDs, rollout percentages, rollback timestamps and post-rollback smoke outcomes here when executed.

## Defence outline

- First minute. Connect to the production server and demonstrate a tenant-scoped read or a widget.
- Next two minutes. Trace one tool from its input schema through OAuth and tenant resolution, database query and validated result.
- Next minute. Explain one isolation decision and show the specific staging test that proves it.
- Final minute. Explain a change you personally made, why, and the check that confirmed it.

## Hostnames and waiver status

Use the proposed staging address at https://learn-mcp-step-18-staging.moiduddin555.workers.dev/mcp and the proposed production fallback at https://learn-mcp-step-18.moiduddin555.workers.dev/mcp. The bootcamp custom-domain requirement remains pending. Treat both addresses as proposed until each has been deployed and passes authenticated smoke tests.
