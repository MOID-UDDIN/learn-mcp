#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${GITHUB_REPOSITORY:-}" = MOID-UDDIN/learn-mcp
test "${GITHUB_REF:-}" = refs/heads/main
test -n "${CLOUDFLARE_API_TOKEN:-}"

mode=${1:?Set a deployment mode}
case "$mode" in
  staging) ;;
  production) bash scripts/verify-production-approval.sh ;;
  *) exit 2 ;;
esac

# First deployments require the secrets to be supplied with the version.
# The temporary file is never included in a build artifact.
umask 077
secrets_file=$(mktemp)
trap 'rm -f "$secrets_file"' EXIT
node --input-type=module - > "$secrets_file" <<'JS'
const { BETTER_AUTH_SECRET, CONFIRMATION_SECRET } = process.env;
if (typeof BETTER_AUTH_SECRET !== "string" || BETTER_AUTH_SECRET.length < 32 ||
    typeof CONFIRMATION_SECRET !== "string" || CONFIRMATION_SECRET.length < 32 ||
    BETTER_AUTH_SECRET === CONFIRMATION_SECRET) {
  throw new Error("Set two distinct Worker secrets of at least 32 characters in the protected environment.");
}
console.log(JSON.stringify({ BETTER_AUTH_SECRET, CONFIRMATION_SECRET }));
JS
unset BETTER_AUTH_SECRET CONFIRMATION_SECRET
npx --no-install cf deploy --mode "$mode" --prebuilt --secrets-file "$secrets_file"
