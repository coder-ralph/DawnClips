---
name: db-migration
description: Add or change DawnClips database schema as a new numbered SQL phase (supabase/schema-phaseN.sql) kept in sync with supabase/schema.sql, with idempotency, backward compatibility, RLS, grants and revokes, PGlite tests and the README migration step. Use for any new table, column, policy, function, trigger, index or grant change under supabase/.
---

# DB migration (SQL phase)

DawnClips has no migration tool. A migration is a numbered SQL file the owner pastes into the Supabase SQL editor **before** deploying the app version that needs it. `supabase/schema.sql` is the full schema for fresh projects and must stay equal to "baseline + every phase".

## 1. Orient

1. Find the newest phase: `ls supabase/schema-phase*.sql | sort -V | tail -1`. The new file is `N+1`.
2. Read that newest phase fully: it is the style reference (header comment, grants, comments).
3. Read how the closest existing feature enforced its rule, and its test (for example `supabase/schema-phase27.sql` with `tests/mention-privacy.test.ts`).
4. Never edit an applied phase file or an existing migration. Fix forward in a new phase.

## 2. Write `supabase/schema-phase<N>.sql`

Header comment, in the existing style: what the phase does, `Run after schema-phase<N-1>.sql, BEFORE deploying this version. Safe to run more than once.`, one line per object it adds or replaces, and what stays unchanged for existing users.

Rules (each is already true across phases 3 to 27):

- **Idempotent.** Use `add column if not exists`, `create table if not exists`, `create index if not exists`, `create or replace function`, `drop policy if exists` before `create policy`, `drop trigger if exists` before `create trigger`, `on conflict do nothing` in backfills. Running the file twice must change nothing and not fail.
- **Backward compatible.** The old app version keeps running between running the SQL and finishing the deploy. Add nullable columns or columns with defaults. Do not drop, rename or retype anything the deployed app uses. Behavior for existing rows must not change until a person opts in.
- **No function overloads.** Today every `public` function has exactly one signature (`create or replace` with the same argument list). Tests replay earlier phases on top of the schema, and a second signature leaves two callable functions. To extend behavior, keep the signature, or change an internal helper that the public entry points already call (as phase 26 and 27 did with `record_mentions`), or add a new function name.
- **Identity.** Policies and functions read `auth.jwt()->>'sub'`. Never use `auth.uid()` (null with Clerk tokens). Never take a user id as a parameter when the caller is the signed-in person; resolve the profile from the `sub`.
- **Security definer.** Every `security definer` function sets `set search_path = public` (or the exact schemas it needs) and validates its own inputs and ownership.
- **Grants.** For every new function: `revoke all on function public.f(<arg types>) from public, anon[, authenticated];` and then an explicit `grant execute ... to authenticated` (signed-in people) or `to service_role` (server-only work). Internal helpers get no grant. New tables: `enable row level security`, select policies by `sub`, and `revoke insert, update, delete ... from anon, authenticated` when writes go through functions (the project default, see `likes`, `comments`, `follows`).
- **Do not leak.** Blocked people, deleted accounts and unreadable posts are skipped silently; a new rule must not reveal who blocked whom or what a private setting is.
- **No destructive statements** (`drop table`, `delete from`, `truncate`, `update` of existing rows) unless the task requires it and the owner approved. Say so in the header.

## 3. Sync `supabase/schema.sql`

Append the new phase file to the end of `schema.sql`, byte for byte (tests assert `schema.includes(phase)` and the newest phase is the end of the file). Do it with an explicit append, for example `cat supabase/schema-phase<N>.sql >> supabase/schema.sql` after checking the file ends with a newline. Phase 2 is an old delta whose content is already in the `schema.sql` body and is not appended; phases 3 and later are.

## 4. Check it

Run the read-only checker from the repo root:

```bash
node .claude/skills/db-migration/scripts/check-phases.mjs
```

It verifies that phases 3 to N are verbatim in `schema.sql`, the newest phase is last, the header says when to run it, no function has two signatures, no `auth.uid()`, every `security definer` function sets `search_path`, and README names the newest phase. It prints findings and exits 1 on a problem; it never edits files. It is a lint, not proof: it does not run the SQL.

## 5. Test it (PGlite)

Add `tests/<feature>.test.ts` modeled on `tests/mention-privacy.test.ts`:

- Source checks that always run: `schema.endsWith(phase)`, only the intended `create or replace function` names, expected `revoke`/`grant` lines, no unintended `drop`/`delete`/`update`.
- Database checks that load `supabase/schema.sql` into PGlite (copy the loader from the model test; it skips when PGlite cannot be imported, and `tests/pglite-installed.test.ts` turns that into a failure). Cover: the allowed path; each refused path (wrong owner, signed out, blocked, invalid value); default behavior for existing users; running the new phase file a second time; the grants (`anon` and `authenticated` cannot call what they must not). Switch identity with `set_config('request.jwt.claims', ...)` and `set role authenticated|service_role`, as the model test does.
- PGlite is a devDependency, so `npm ci` installs it. Run the new file with `npx tsx --test tests/<feature>.test.ts`, then `npm test`, and check `# skipped` is 0. PGlite's clock is coarse (200 rapid inserts produced 14 distinct `now()` values), so never assert an order that depends on `created_at` of rows inserted back to back: add an explicit tiebreak or compare as sets.

## 6. Docs and handoff

- README, Supabase step: update "the newest is `schema-phaseN.sql`". Add or update the feature's README section (existing ones say "Run `supabase/schema-phaseN.sql` ... **before** deploying this version" and what it changes).
- App code that calls the new SQL must tolerate the old schema only if the deploy order cannot be guaranteed; otherwise state "run SQL first".
- In the handoff, list the SQL file to run, in order, with "run before deploying", and note it is idempotent. Use `/handoff`.
