# Changelog

## Unreleased

- Prepared the Step 17 application source, tests, and synthetic fixtures for the Step 18 migration.
- Replaced copied Cloudflare resource IDs with placeholders and made the live verifier require an explicit Step 18 endpoint.
- Drafted the cross-client test plan and release procedure. Release version and verification evidence are pending.
- Prepared typed Cloudflare mode configuration, a workers.dev fallback, and CI release jobs that verify mode-specific artifacts and approval.
- Added an authenticated staging isolation gate and comparable Anthropic eval baseline checks. Live execution remains pending.
