---
name: handoff
description: Finish a DawnClips task - check git state and remote branches, decide main vs a new branch, write the conventional commit message and a concise PR title and description, list changed files and migration or deployment steps, and build a ZIP containing only the intended files. Use when work is ready to hand to the owner, or whenever a commit message, branch name or PR text is needed. Never commits or pushes.
---

# Handoff

The owner commits and pushes. This skill prepares everything for that and changes no git state. Run `/verify-change` first and carry its results into the report.

## 1. Inspect git (read-only)

```bash
git status --short
git branch --show-current
git log --oneline -3
git ls-remote --heads origin        # remote branch names, to avoid duplicates
```

- Local `main` may be behind `origin/main` (the owner merges PRs on GitHub). Compare `git log -1 origin/main` only if the remote is fetched; do not run `git pull`, `git checkout`, `git stash`, `git reset` or `git add -A` on your own.
- Split the modified files into **intended** (this task) and **unrelated** (already modified before you started, or touched by tools such as `next dev` managed blocks). Unrelated files stay as they are and out of the ZIP.

## 2. Branch and PR

`main` is protected by rulesets: a pull request is required, the `Verify` CI check must pass, and force pushes are blocked. Every change therefore goes through a branch and a PR; never suggest committing straight to `main` unless the owner says they can bypass the rule.

- **Small, isolated change** (few files, one area, no SQL, auth or storage changes, easy to revert): a short-lived branch, one commit, a brief PR description.
- **Extensive or risky change** (several areas or many files, any `supabase/` change, auth, R2 or notification behavior, dependency changes): the same, with the full description from section 4 and migration notes.
- Name the branch `type/short-kebab-name` (`feat/`, `fix/`, `chore/`, `docs/`, `refactor/`, `test/`), following existing names such as `feat/mention-privacy-setting` and `ci/github-actions`. Make sure the name is not in the `ls-remote` output.
- Do not create the branch or commit unless the owner asked. Suggest `git switch -c <name>`.
- `Verify` runs on the PR. Do not say CI passed until it has run on GitHub.

## 3. Commit message

Conventional Commits: `type(scope): imperative summary` (72 characters or fewer, no period). Types: `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `perf`. Scope is the area (`feed`, `player`, `comments`, `settings`, `deps`, `db`, `agents`). Add a short body, wrapped at about 72 columns, that says why and any deploy order ("Run schema-phaseN.sql before deploying."). End with the attribution lines the session's system instructions require; add none that they do not list.

## 4. PR title and description

Title = the commit subject. Description, short and professional, no filler:

```
## Summary
One to three sentences: what changes and why.

## Changes
- Grouped bullets by area.

## Migration and deployment
- SQL to run, in order, before deploying (or "None").
- New environment variables or settings (or "None").

## Verification
Commands run with results; what was skipped or not run, and why.

## Notes
Risks, follow-ups, issues noticed but not changed.
```

Do not add a section titled "Testing Checklist". End with the PR attribution line the session requires.

## 5. Handoff report to the owner

1. Summary of what changed (2 to 4 lines).
2. Changed files, grouped by area, one line each. New, modified and **deleted** files are marked; a ZIP cannot delete, so list deletions explicitly.
3. Migration and deployment steps, in order.
4. Verification results from `/verify-change`, including skipped and not-run items.
5. Concerns, limitations, "noticed, not changed".
6. Branch decision with the suggested name, commit message, PR title and description.
7. The ZIP.

## 6. ZIP of intended files only

From the repo root, zip exactly the intended new and modified files, with paths relative to the root so the owner can unzip over the project:

```bash
zip -X <outdir>/<name>.zip <file> <file> ...
unzip -l <outdir>/<name>.zip      # confirm the list matches the changed-file summary
```

- Create it outside the repo (the session scratchpad or an outputs directory), never inside it.
- Exclude `node_modules/`, `.next/`, `*.tsbuildinfo`, logs, `.env*` and every unrelated modified file. Do not zip a directory wholesale.
- Name it after the change, for example `update66-short-name.zip`, and deliver it with the environment's file-delivery tool.
- Say plainly that nothing was committed, pushed or deployed.
