---
name: verify-change
description: Verify a DawnClips change before calling it done - typecheck, lint, the node:test suite with PGlite so database tests really run, the production build when routing or config is touched, and a regression map of what to exercise by hand per area (feed, player, comments, mentions, notifications, profiles, settings, uploads). Use before reporting any code change as complete.
---

# Verify a change

Goal: an honest, reproducible result. Never say "tests pass" without saying what ran and what did not.

## 1. Scope the change

`git status --short` and `git diff --stat`. Note the areas touched; they pick the extra checks in step 4. Leave unrelated modified files alone.

## 2. Always run (from the repo root)

```bash
npm run typecheck
npm run lint
npm test
```

- These are the same steps CI (`Verify`) runs, so a green local run predicts a green PR check.
- PGlite is a devDependency, so `npm ci` installs it and the database tests run. If PGlite is missing, `tests/pglite-installed.test.ts` fails with a message saying so; run `npm ci` and rerun. Do not install it another way or ignore that failure.
- Report the counts `npm test` prints (`# tests`, `# pass`, `# fail`, `# skipped`) instead of quoting a remembered total. `# skipped` should be 0; explain any other value.
- Known flake: `tests/relationships.test.ts`, "followers and following lists: complete, paginated, with the viewer's own follow state", fails about 1 run in 40 because PGlite's clock is coarse and two follows can get the same timestamp. If only that test fails, rerun the file once. If it then passes, report it as the known flake and change nothing. Delete this bullet when the test is fixed.
- A failing test is a finding. Fix the code, or update an assertion only when the behavior change is intended and part of the task. Do not delete, skip or loosen tests to get green. After three different failed fixes, stop and report what you found.
- Faster loop while working: `npx tsx --test tests/<file>.test.ts` (shell globs such as `tests/comment*.test.ts` work).

## 3. Production build (only when needed)

Run `npm run build` when the change touches `app/` routing or layouts, `proxy.ts`, `next.config.ts`, caching or Suspense boundaries, server/client boundaries, `package.json` or dependencies. Cache Components errors such as request data read outside Suspense only show up in a build.

- It needs network (Google Fonts via `app/layout.tsx`) but no environment variables: CI builds with none. If it fails for lack of network, report "build not verified: <reason>" rather than skipping silently.
- It writes `.next/` (ignored) and `next dev`/`next build` may rewrite the managed blocks in `AGENTS.md` and `next-env.d.ts`. Do not revert those blocks; do not stage unrelated churn.

## 4. Regression map

Run the related tests, then exercise by hand what tests cannot see, at mobile width and desktop width and in both themes (`data-theme` dark and light).

| Area touched | Related tests | By hand |
| --- | --- | --- |
| Feed, clip pages | `clip-state`, `feed-pagination`, `post-routes-and-open`, `route-loading` | Home and Explore load, infinite scroll, open and close a clip, back button |
| Player | `video-player-mobile`, `mobile-player-controls`, `mini-player`, `player-*`, `post-menu-and-speaker`, `viewer-loading-and-fullscreen` | Play, seek, mute, fullscreen, mini player, controls hidden under sticky headers, touch targets on phone |
| Comments, replies | `comment-*`, `comments-ui`, `hidden-comments`, `link-preview` | Post, reply, timed comment, edit, delete thread with images, link cards |
| Mentions | `mention-*`, `mentions*`, `suggestions`, `post-mentions-ui` | Picker, privacy setting (Everyone, Following, No one), refused mention message |
| Notifications, realtime | `notifications-push-db`, `reply-notifications`, `realtime-sync`, `push-badge` | One notification per reply, unread badge, live comment arrival |
| Profiles, relationships | `profile-*`, `mlbb-profile`, `relationships`, `relationship-ui` | Public profile fields, follow, mute, restrict, block, menu labels |
| Settings | `profile-validation`, `schema-rls`, `mention-privacy` | Each toggle saves and persists after reload; Privacy descriptions wrap on phone |
| Uploads, R2, photos | `storage-security`, `photo-*`, `mp4-faststart`, `admin-storage-settings` | Video and photo upload, publish, delete removes objects, upload pause |
| Auth, admin | `auth-screen`, `admin-dashboard`, `account-lifecycle` | Signed-out redirects, 401 from APIs, `/admin` is 404 for non-owners |
| `supabase/` | all `*-db` tests, `schema-rls`, `social-schema` | Use `/db-migration`; run its checker |

State which by-hand checks you could not do (an agent without a browser cannot do them).

## 5. Report

One short block: each command, pass or fail with counts, skipped tests, build status (ran, failed, or not verified and why), manual checks done or left for the owner. Put discovered but unrelated problems in a separate "Noticed, not changed" list.
