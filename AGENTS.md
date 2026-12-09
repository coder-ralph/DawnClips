# AGENTS.md

Shared instructions for AI coding agents (Claude Code, Codex, Cursor and others) working on DawnClips: an MLBB video highlights and photo posts social app. Stack: Next.js 16.5 (Cache Components, partial prefetching), React 19.3, TypeScript, Tailwind 4, Clerk 7 (auth), Supabase (Postgres + RLS), private Cloudflare R2 (files), Vercel. `README.md` and `docs/architecture.md` are the source of truth for behavior; this file only holds the rules and workflows an agent needs on every task.

## Working rules

- Do only what the task asks. Report other problems you find; do not fix them.
- Read the nearby code and copy its patterns before writing new code. Use the `@/` path alias.
- Preserve unrelated uncommitted changes and existing formatting. Do not reformat files you did not need to change.
- Ask the owner before you: add a dependency, add CI or other infrastructure, change auth or the data model beyond the task, edit an already-applied SQL phase, or weaken, skip or delete a test.
- Do not report a task as done until `typecheck`, `lint` and the tests have run. State each result, and say plainly what was skipped or not run.
- Never commit, push or deploy unless the owner explicitly asks.

## Commands

| Command | Use |
| --- | --- |
| `npm run dev` | Dev server (`next dev` also maintains the managed blocks at the end of this file) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint (Next core-web-vitals + TypeScript) |
| `npm test` | `node:test` through `tsx` over `tests/**/*.test.ts` |
| `npx tsx --test tests/<file>.test.ts` | One test file |
| `npm run build` | Production build. Needs network access (`app/layout.tsx` loads Google Fonts). No environment variables are required: CI builds with none |

Database tests run the real `supabase/schema.sql` on PGlite (`@electric-sql/pglite`, a devDependency that `npm ci` installs). Their loaders skip when PGlite cannot be imported, and a skip counts as a pass, so `tests/pglite-installed.test.ts` fails the run instead. If it fails, run `npm ci`; do not work around it. The `# skipped` line of `npm test` should be 0. Read the counts from the output rather than quoting a remembered number.

CI (`.github/workflows/ci.yml`, job `Verify`) runs `npm ci`, typecheck, lint, tests and build on pull requests to `main`, pushes to `main` and manual dispatch. It deploys nothing; Vercel does that. Do not claim CI passed until it has run on GitHub.

## Architecture rules that must hold

- **Identity.** The Clerk `sub` is the only trusted identity. Every API route and Server Action calls `auth()` and returns 401 when signed out. Never accept a user id from the client. Admin pages are checked in `proxy.ts` and again in `lib/admin/auth.ts`.
- **Supabase.** User-scoped work uses `lib/supabase/server.ts` (forwards the Clerk token). Privileged work uses `createAdminSupabaseClient()` from `lib/supabase/admin.ts` (service role, server only), which must never also forward the user's token. RLS policies read `auth.jwt()->>'sub'`, never `auth.uid()` (null for Clerk tokens). Writes go through `security definer` functions (`callSocial` in `lib/social.ts`), not direct table writes.
- **R2 holds files only.** Keys are owned by a profile id; deletes are owner-bound (`deleteObject(key, ownerId)`). Uploads: the server validates, checks the upload pause (`lib/storage-guard.ts`), then issues a short-lived presigned URL; the browser uploads straight to R2. Private and unlisted playback uses `authorize_clip_playback` plus a signed URL that is never stored. Delete R2 objects before database rows and do not report success if cleanup fails.
- **Next.js 16.** `cacheComponents` and `partialPrefetching` are on: request data (`auth()`, cookies, headers) must sit behind Suspense or a dynamic boundary. The middleware file is `proxy.ts`; its matcher must keep `/__clerk/(.*)`. Read `node_modules/next/dist/docs/` before changing routing, caching or config. The Clerk "Expected the resume to render ReactClerkProvider" log is a known benign message (`docs/architecture.md`).
- **UI.** Every change must work on mobile and desktop and in both themes (`[data-theme="dark"|"light"]` tokens in `app/globals.css`). The video player root uses `isolate` so its controls stay under sticky headers; keep it.
- **Tests.** Follow the existing style: source-text assertions plus PGlite database tests. Fix regressions by correcting code or by updating an assertion for intentionally changed behavior, never by loosening it.
- **Docs.** `README.md` ("Architecture notes that later phases must keep") lists the invariants above in more detail. Update README when behavior or the newest SQL phase changes.

## Workflows

Each workflow is a skill: `.claude/skills/<name>/SKILL.md`. Claude Code loads them automatically (`/db-migration`, `/verify-change`, `/handoff`). In any other tool, open the file and follow its steps.

| When | Skill or agent |
| --- | --- |
| Any change to `supabase/` (new phase, column, policy, function, grant) | `.claude/skills/db-migration/SKILL.md` |
| Before reporting a change as done | `.claude/skills/verify-change/SKILL.md` |
| Finishing a task: branch choice, commit message, PR text, ZIP, handoff | `.claude/skills/handoff/SKILL.md` |
| Independent read-only review of a change | `.claude/agents/reviewer.md` |

## Git

- `main` is protected by repository rulesets: a pull request is required, the `Verify` CI check must pass, and force pushes are blocked. Every change lands through a branch and a pull request, so do not plan direct commits to `main`.
- Branch named `type/short-name` (`feat/`, `fix/`, `chore/`, `docs/`, `refactor/`, `test/`). Check `git ls-remote --heads origin` first so the name is not taken. A small, isolated change gets a short-lived branch, one commit and a brief PR description. An extensive or risky change (several areas, SQL, auth, storage) gets the full description and migration notes.
- Conventional Commits: `type(scope): summary`. Always suggest a commit message when work ends, even when you do not commit.
- PR descriptions are short and professional: summary, changes, migration or deployment steps, notes. Do not add a "Testing Checklist" section.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
