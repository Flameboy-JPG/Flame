---
trigger: always_on
---

# Antigravity Workspace Bridge

`AGENTS.md` is symlinked to `CLAUDE.md` so Antigravity and Claude Code share one set of project instructions. Follow everything in `CLAUDE.md` with these Antigravity-specific mappings:

## Tool & Config Equivalents
- **`AskUserQuestion` in `CLAUDE.md`**: use Antigravity's `ask_question` tool (`"Push this commit to origin?"`, options `Push` and `Don't push`).
- **Design docs (`@docs/design-cherri.md`, `@docs/design-fern.md`)**: Antigravity does not auto-expand `@path` syntax, so read the relevant design file explicitly before editing UI.
- **Launch configs (`.claude/launch.json`)**: read `.claude/launch.json` for exact commands and ports (e.g. `fullstack` runs `bun run dev:fullstack` on port `2000`; `fern` runs `BRAND=fern FRONTEND_PORT=2002 bunx vite --strictPort`). Start dev servers with `run_command` (`IsDaemon: true`) and inspect pages with the `browser` subagent.

## Shared Memory (`.claude/memory/`)
This repo shares its persistent agentic memory with Claude Code in `.claude/memory/` (gitignored; contains server hosts, deploy state, incidents, and usernames — **never** stage, commit, or copy private infra/people details into tracked repo files).

- **Session startup**: `.agents/hooks.json` injects `.claude/memory/MEMORY.md` at session start. Treat `MEMORY.md` as an index, not the full truth: read the matching `.claude/memory/<topic>.md` file before relying on details, and check `git log` / live state before assuming prod hasn't moved since a memory was written.
- **When to write or update memory**: proactively update `.claude/memory/` during or at the end of any session that produces durable knowledge across sessions:
  - `feedback` — user corrections or confirmed preferences/workflows (include **Why** and **How to apply**).
  - `project` — deploys (commit SHA, UTC timestamp, which services/dists/mirrors updated), owner decisions, incidents, caveats, or deferred work. Convert relative dates to absolute `YYYY-MM-DD`.
  - `reference` — pointers to external hosts, repos, dashboards, or operational recipes.
  - `user` — user preferences, role, or standing constraints.
- **What NOT to save**: code structure or symbols easily derived by reading the repo, anything already documented in `CLAUDE.md`, or ephemeral one-off task state.
- **Format**: match Claude Code's existing topic files so both tools read and maintain the same files cleanly:

```markdown
---
name: <kebab-case-slug>
description: "<concise one-line description>"
metadata:
  node_type: memory
  type: feedback | project | reference | user
  modified: <ISO-8601 UTC timestamp>
---

<concise factual body>
```

- **Index hygiene**: prefer updating an existing topic file over creating a duplicate. Whenever you add, meaningfully update, or remove a topic file, keep its single-line bullet in `.claude/memory/MEMORY.md` (`- [Title](filename.md) — concise summary`) up to date.
