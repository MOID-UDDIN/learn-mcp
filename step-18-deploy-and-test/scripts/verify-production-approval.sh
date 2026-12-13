#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "${GITHUB_REPOSITORY:-}" = MOID-UDDIN/learn-mcp
test "${GITHUB_REF:-}" = refs/heads/main
test "${GITHUB_RUN_ATTEMPT:-}" = 1
test -n "${GH_TOKEN:-}"
reviewer_ids=$(gh api "repos/$GITHUB_REPOSITORY/environments/step18-production" |
  jq -ce '[.protection_rules[] | select(.type == "required_reviewers" and .prevent_self_review == true)
    | .reviewers[] | select(.type == "User") | .reviewer.id] | select(length > 0)') || {
  echo "Production requires a designated reviewer and GitHub self-review prevention." >&2
  exit 1
}
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/approvals" |
  jq -e --arg actor "$GITHUB_ACTOR" --argjson reviewers "$reviewer_ids" \
    'any(.[]; .state == "approved" and .user.login != $actor
      and (.user.id as $id | $reviewers | index($id) != null)
      and any(.environments[]; .name == "step18-production"))' >/dev/null
test "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq .object.sha)" = "$GITHUB_SHA"
