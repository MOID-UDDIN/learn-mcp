#!/usr/bin/env bash
# Checks literal SQL and same-line driver import forms in production TypeScript.
# It cannot resolve aliases, computed strings, split imports, or indirect calls.
# Text in comments and string examples can produce false positives.
set -eu
cd "$(dirname "$0")/.."

for path in src src/skills src/widgets src/contracts src/index.ts src/db.ts src/tenant.ts src/auth.ts src/auth-ui.ts src/confirmation.ts; do
  if [[ ! -e "$path" ]]; then
    printf 'Architecture check could not find %s\n' "$path" >&2
    exit 2
  fi
done

has_violation=0
check() {
  local rule="$1" pattern="$2" matches status entry file line source
  if matches=$(rg -n --no-heading --with-filename --color never       -g '*.ts' -g '*.tsx' -g '!src/widgets/generated/**' "$pattern" src); then
    while IFS= read -r entry; do
      file=${entry%%:*}
      file=${file//\\//}
      line=${entry#*:}
      source=${line#*:}
      line=${line%%:*}
      [[ "$rule" =~ ^[12]$ && "$file" == src/db.ts ]] && continue
      [[ "$rule" == 3 && "$file" == src/tenant.ts ]] && continue
      if [[ "$rule" == 5 ]]; then
        if [[ "$file" == src/widgets/* ]]; then
          [[ "$source" == *"../../contracts/"* ]] && continue
          [[ "$source" == *"../../"* || "$source" == *"cloudflare:workers"* ]] || continue
        elif [[ "$file" == src/contracts/* ]]; then
          [[ "$source" == *"../"* || "$source" == *"cloudflare:workers"* ]] || continue
        else
          [[ "$source" == *"./widgets/"* && "$source" != *"./widgets/generated/"* ]] || continue
        fi
      fi
      if [[ "$rule" == 4 ]]; then
        if [[ "$source" =~ \.BETTER_AUTH_SECRET && "$file" =~ ^src/(auth|auth-ui)\.ts$ ]]; then continue; fi
        if [[ "$source" =~ \.CONFIRMATION_SECRET && "$file" == src/confirmation.ts ]]; then continue; fi
      fi
      if [[ "$rule" == 2 && "$source" =~ ^[[:space:]]*import[[:space:]]+type[[:space:]] ]]; then
        case "$file" in
          src/events.ts|src/imports.ts|src/retrieval.ts) continue ;;
        esac
      fi
      printf 'Rule %s violation at %s:%s\n' "$rule" "$file" "$line" >&2
      has_violation=1
    done <<< "$matches"
  else
    status=$?
    if [[ "$status" != 1 ]]; then
      printf 'Rule %s search failed with status %s\n' "$rule" "$status" >&2
      exit 2
    fi
  fi
}

check 1 "[\"'](BEGIN([[:space:]]+READ[[:space:]]+ONLY)?[\"']|[[:space:]]*(SELECT[[:space:]]+)?set_config[[:space:]]*\([[:space:]]*'app\.tenant_id')"
check 2 "(from[[:space:]]+|import[[:space:]]+|(import|require)[[:space:]]*\([[:space:]]*)[\"']pg([\"']|/)"
check 3 'org:\$\{[^}]*(orgId|organizationId)'
check 4 '\.(BETTER_AUTH_SECRET|CONFIRMATION_SECRET)\b'
check 5 "(from[[:space:]]+|import[[:space:]]+|(import|require)[[:space:]]*\([[:space:]]*)[\"'](\.\.?/|cloudflare:workers)"
if matches=$(rg --pcre2 --multiline -n --no-heading --with-filename --color never \
    '(?s)(?:\bconst\s+\w+InputSchema\s*=\s*|\binputSchema\s*:\s*)z\.(?:strictObject|object)\(\s*\{[^}]*?\K\b(?:orgId|org_id|userId|user_id)\s*:' src/index.ts); then
  while IFS= read -r entry; do
    file=${entry%%:*}
    line=${entry#*:}
    printf 'Rule 6 violation at %s:%s\n' "${file//\\//}" "${line%%:*}" >&2
    has_violation=1
  done <<< "$matches"
else
  status=$?
  if [[ "$status" != 1 ]]; then
    printf 'Rule 6 search failed with status %s\n' "$status" >&2
    exit 2
  fi
fi
if [[ "$has_violation" != 0 ]]; then
  exit 1
fi
printf 'Architecture check passed.\n'
