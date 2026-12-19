#!/usr/bin/env python3
"""Inject the shared .claude/memory/MEMORY.md index at Antigravity session start."""

import json
import subprocess
import sys
from pathlib import Path
from typing import Optional


def find_memory_index(repo_root: Path) -> Optional[Path]:
    local = repo_root / ".claude" / "memory" / "MEMORY.md"
    if local.is_file():
        return local

    # In a git worktree, fall back to the main checkout's shared memory folder.
    try:
        common_git = subprocess.check_output(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=str(repo_root),
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if common_git:
            common_path = Path(common_git)
            if not common_path.is_absolute():
                common_path = (repo_root / common_path).resolve()
            main_root = common_path.parent
            candidate = main_root / ".claude" / "memory" / "MEMORY.md"
            if candidate.is_file():
                return candidate
    except Exception:
        pass

    return None


def main() -> None:
    # Consume stdin payload if present.
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        payload = {}

    repo_root = Path(__file__).resolve().parents[2]
    cwd = payload.get("cwd")
    if isinstance(cwd, str) and cwd and (Path(cwd) / ".claude" / "memory" / "MEMORY.md").is_file():
        memory_index = Path(cwd) / ".claude" / "memory" / "MEMORY.md"
    else:
        memory_index = find_memory_index(repo_root)

    if not memory_index:
        print("{}")
        return

    content = memory_index.read_text(encoding="utf-8").strip()
    if not content:
        print("{}")
        return

    memory_dir = memory_index.parent
    message = (
        f"# Shared Project Memory Index ({memory_index})\n\n"
        f"This project shares its auto-memory with Claude Code in `{memory_dir}` "
        f"(gitignored — never commit anything from it).\n"
        f"- Read the relevant topic file (`{memory_dir}/<file>.md`) on demand before acting on prod state, deploys, past decisions, or known traps.\n"
        f"- Update existing topic files (or add new ones) and keep `MEMORY.md` in sync whenever a session produces durable knowledge, following `.agents/rules/antigravity.md`.\n\n"
        f"{content}"
    )

    out = {
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": message,
                }
            }
        ]
    }
    print(json.dumps(out))


if __name__ == "__main__":
    main()
