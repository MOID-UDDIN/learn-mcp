# Step 00: Readiness Check Notes

## Environment & Tool Versions

- **Operating System:** Windows 11
- **Coding Agent:** Google Antigravity (used instead of Claude Desktop because I do not have a paid Claude subscription)
- **Git Management:** GitHub Desktop (`origin` points to `https://github.com/MOID-UDDIN/learn-mcp.git`)
- **Node.js:** `v24.11.1` (meets v24+ requirement)
- **npm:** `11.6.2`
- **Git:** `git version 2.52.0.windows.1`
- **Wrangler:** `4.170.0`

## Readiness Checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pending (fork and clone complete; diff review of `NOTES.md`, commit `step-00: readiness check`, tag `step-00-done`, and push to `origin` are still pending) | None yet (recommended if needed: 15.1, 15.2) |
| 2. The terminal | Yes (executed all four version commands and `$env:STOCKROOM_ENV` tests in PowerShell myself; reviewed the environment variable session-scope explanation with learning assistance) | None |
| 3. Reading TypeScript | With assistance (completed official questions and retest with learning assistance; not independently passed) | None yet (recommended for review: 13.1, 13.3, 13.6, 14.2, 14.4, 14.5, 14.8, 14.9) |
| 4. HTTP, JSON and APIs | Partial / with assistance (executed the `curl.exe` HTTP request myself; reviewed response interpretation, status code, and `Authorization: Bearer` concepts with learning assistance) | None yet (recommended for review: 14.7) |
| 5. SQL basics | With assistance (SQL query output and primary/foreign key concepts completed with learning assistance) | None yet (recommended for review: 19.2, 19.3) |
| 6. Keeping secrets safe | Partial / with assistance (`.gitignore` inspection passed independently; `.dev.vars`, `wrangler secret put`, and key-rotation concepts completed with learning assistance) | None yet (recommended for review: 14.7, 17.8, field guide F0, F1, F6) |
| 7. Working with Claude in a Claude project | Antigravity equivalent (verified local workspace, `AGENTS.md` non-commit rule, plan-before-acting, command approval, permissions check, direct `build-mcp-server/SKILL.md` usage without edits, and clean GitHub Desktop history; Claude-specific features noted below) | None yet (recommended for review: 12.1, 12.3, 12.6, 12.8, 16.1) |

## Recommended Book Sections for Remaining Gaps

I have not read these book sections yet; they are listed from `step-00-readiness-check/README.md`. According to the official readiness checklist, these remaining learning gaps should be closed before starting Step 01:

- **Check 3 (Reading TypeScript):** `13.1`, `13.3`, `13.6`, `14.2`, `14.4`, `14.5`, `14.8`, `14.9`
- **Check 4 (HTTP, JSON and APIs):** `14.7`
- **Check 5 (SQL basics):** `19.2`, `19.3`
- **Check 6 (Keeping secrets safe):** `14.7`, `17.8`, field guide `F0`, `F1`, `F6`
- **Check 7 (Agent workflow):** `12.1`, `12.3`, `12.6`, `12.8`, `16.1`

## Google Antigravity Setup & Limitations

I am using **Google Antigravity** as my local coding agent instead of **Claude Desktop / Claude Projects**:

- **What works equivalently in Antigravity:**
  - Local workspace on `D:\learn-mcp` with `AGENTS.md` loaded automatically as project instructions (prohibiting the agent from committing, tagging, or pushing).
  - Separate conversation threads per step, plan-before-acting, command approval before execution, and manual Git review/commit/tag/push in GitHub Desktop.
  - Direct reading of `.claude/skills/<name>/SKILL.md` on request (verified with `build-mcp-server/SKILL.md` without modifying any files).
- **Claude-specific limitations:**
  - No Claude Project UI, no **Customize → Plugins / Skills** menu, and no native `/` skill picker (`.claude/skills/` is not auto-loaded by Antigravity).
  - No Anthropic cloud sessions when my computer is off.
  - Antigravity is a coding agent, not the `claude.ai` / Claude Desktop MCP client; deployed servers in Step 01+ will still need testing in supported MCP clients (such as MCP Inspector locally, ChatGPT, or `claude.ai` where available).

## Reflection

I learned how to set up my development environment and manage a GitHub fork.
Understanding terminal commands and environment variables was challenging, so I practiced them with guidance.
I will improve my TypeScript, Git and command-line skills independently.
