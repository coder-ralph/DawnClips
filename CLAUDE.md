@AGENTS.md

## Claude Code

- Skills in `.claude/skills/` load automatically; type `/db-migration`, `/verify-change` or `/handoff`, or let Claude pick one from its description.
- Use the `reviewer` subagent for an independent, read-only review before handoff. It has no Write/Edit tool, and a hook registered in `.claude/settings.json` (`.claude/hooks/readonly-bash.mjs`) blocks its write commands. That hook is a guard, not a sandbox; Claude Code asks you to trust project hooks on first use.
- Keep Claude-only notes here. Shared rules belong in `AGENTS.md` so other agents read them too.
