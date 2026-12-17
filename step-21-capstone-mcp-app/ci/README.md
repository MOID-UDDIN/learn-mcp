# CI for Step 21

`step-21-ci.yml` is the workflow for this step. It is kept inside the step folder so the bootcamp-owned repository root is never modified by tooling; the root `.github/workflows/` directory belongs to your fork's release setup.

To enable it in your fork, copy the file to `.github/workflows/step-21.yml` at your fork's root (GitHub only reads workflows from that path) using GitHub Desktop or your own terminal:

```bash
cp step-21-capstone-mcp-app/ci/step-21-ci.yml .github/workflows/step-21.yml
```

Committing that copy is a root-level change to your fork, so make it yourself rather than asking an agent to. The workflow needs no secrets: it installs dependencies with `npm ci`, runs typecheck, widget build, unit tests, architecture and SQL tenant-filter checks, validates the 25-prompt eval set offline, and runs the full integration suite against a disposable job-service Postgres 16 bound to `127.0.0.1:55423` with ephemeral randomly generated secrets. It never deploys, never touches Cloudflare or Neon accounts, and makes no paid API calls. Release deployment stays manual and follows [RELEASE.md](../RELEASE.md).
