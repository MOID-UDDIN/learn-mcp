#!/usr/bin/env bash
# Step 21 architecture boundary checks (rules documented in ARCHITECTURE.md).
# Delegates to a dependency-free Node implementation so the same checks run
# locally and in CI regardless of ripgrep availability.
set -eu
cd "$(dirname "$0")/.."

node_bin="$(command -v node || true)"
if [[ -z "$node_bin" ]]; then
  for candidate in \
    "/c/Program Files/nodejs/node.exe" \
    "/c/Program Files (x86)/nodejs/node.exe" \
    "/mnt/c/Program Files/nodejs/node.exe" \
    "/mnt/c/Program Files (x86)/nodejs/node.exe" \
    "$HOME/AppData/Roaming/nvm"/*/node.exe \
    "/usr/local/bin/node" \
    "/opt/homebrew/bin/node"; do
    if [[ -x "$candidate" || -f "$candidate" ]]; then
      node_bin="$candidate"
      break
    fi
  done
fi
if [[ -z "$node_bin" ]]; then
  printf 'check-architecture.sh: node executable not found on PATH or common install locations\n' >&2
  exit 2
fi
exec "$node_bin" scripts/check-architecture.mjs
