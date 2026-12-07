import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { discoverCount, mapSuggestedProfiles, suggestionCount, suggestionLabel } from "../lib/suggestions";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

test("suggestions are read from the database answer and bad rows are dropped", () => {
  assert.equal(suggestionCount, 4);
  assert.equal(discoverCount, 30);
  assert.deepEqual(mapSuggestedProfiles(null), []);
  assert.deepEqual(mapSuggestedProfiles({}), []);
  assert.deepEqual(mapSuggestedProfiles("x"), []);

  const people = mapSuggestedProfiles([
    { id: id(1), username: "ahmaddanisha3c4go", display_name: "Ahmad", avatar_url: "https://img.clerk.com/a.png", reason: "new", via_name: null },
    { id: id(1), username: "duplicate", display_name: "Dup", reason: "new" },
    { id: "not-a-uuid", username: "bad", display_name: "Bad", reason: "new" },
    { id: id(2), username: "", display_name: "No username", reason: "new" },
    null,
    "junk",
    { id: id(3), username: "ana", display_name: "", avatar_url: "", reason: "unknown-reason", via_name: "  " },
    { id: id(4), username: "ben", display_name: "Ben", avatar_url: null, reason: "followed_by", via_name: " Ana " },
    { id: id(5), username: "cy", display_name: "Cy", avatar_url: null, reason: "followed_by", via_name: null },
  ]);
  assert.deepEqual(
    people.map((person) => [person.username, person.displayName, person.avatarUrl, person.reason, person.viaName]),
    [
      ["ahmaddanisha3c4go", "Ahmad", "https://img.clerk.com/a.png", "new", null],
      // No display name falls back to the username, an unknown reason to the plain label.
      ["ana", "ana", null, "suggested", null],
      ["ben", "Ben", null, "followed_by", "Ana"],
      // "Followed by" with nobody to name is not shown as such.
      ["cy", "Cy", null, "suggested", null],
    ],
  );
});

test("each suggestion gets a short, subtle label", () => {
  assert.equal(suggestionLabel({ reason: "new", viaName: null }), "New to DawnClips");
  assert.equal(suggestionLabel({ reason: "suggested", viaName: null }), "Suggested for you");
  assert.equal(suggestionLabel({ reason: "follows_you", viaName: null }), "Follows you");
  assert.equal(suggestionLabel({ reason: "followed_by", viaName: "Ana" }), "Followed by Ana");
  assert.equal(suggestionLabel({ reason: "followed_by", viaName: null }), "Suggested for you");
});

test("the rail shows Players to follow after Popular creators and before the disclaimer, with See all, hover cards, and the follow button outside the link", () => {
  const rail = read("components/feed/discovery-rail.tsx");
  const creators = rail.indexOf('id="rail-creators"');
  const suggested = rail.indexOf("<SuggestedUsers");
  const disclaimer = rail.indexOf("siteConfig.disclaimer");
  assert.ok(creators > 0 && suggested > creators && disclaimer > suggested, "order: creators, suggestions, disclaimer");
  // Fetched alongside the trending data, so a slow or failing lookup never holds up or breaks the rail.
  assert.match(rail, /Promise\.all\(\[trendingSidebar\(\), fetchSuggestedProfiles\(\)\]\)/);
  // Popular creators open the profile hover card, like the names on clips.
  assert.match(rail, /<ProfileHoverLink username=\{creator\.username\} href=\{`\/profile\/\$\{creator\.username\}`\}/);
  assert.doesNotMatch(rail, /<Link\b/);

  const list = read("components/feed/suggested-users.tsx");
  assert.match(list, /if \(people\.length === 0\) return null/);
  assert.match(list, />Players to follow<\/h2>/);
  assert.doesNotMatch(list, /Suggested for you<\/h2>/);
  assert.match(list, /href="\/explore\/players"/);
  assert.match(list, /href=\{`\/profile\/\$\{person\.username\}`\}/);
  assert.match(list, /<ProfileHoverLink\s+username=\{person\.username\}/);
  assert.match(list, /<FollowButton profileId=\{person\.id\} following=\{false\} size="sm"/);
  const link = list.slice(list.indexOf("<ProfileHoverLink"), list.indexOf("</ProfileHoverLink>"));
  assert.doesNotMatch(link, /FollowButton/);
  // Both the Home and the Explore page use this one rail.
  assert.match(read("app/(main)/page.tsx"), /<DiscoveryRail \/>/);
  assert.match(read("app/(main)/explore/page.tsx"), /<DiscoveryRail \/>/);
});

test("/explore/players is Discover players: up to 30 people, the same rows and loader as the rail, with every state handled", () => {
  const page = read("app/(main)/explore/players/page.tsx");
  assert.match(page, /title: "Discover players"/);
  assert.match(page, /<PageHeader title="Discover players"/);
  assert.match(page, /loadSuggestedProfiles\(discoverCount\)/);
  // Rows are the rail's rows (avatar, name and @handle with the hover card, label, Follow), not a second copy.
  assert.match(page, /<SuggestedPlayerRow key=\{person\.id\} person=\{person\} variant="page" \/>/);
  // Signed out, could not load, and nobody to suggest each get their own message.
  assert.match(page, /!isAuthenticated/);
  assert.match(page, /!result\.ok/);
  assert.match(page, /result\.people\.length === 0/);
  // Not for search engines: the list is different for every viewer.
  assert.match(page, /robots: \{ index: false, follow: false \}/);
  // The Explore nav item stays highlighted on this page (it is under /explore).
  assert.match(read("components/layout/sidebar-nav.tsx"), /pathname\.startsWith\(`\$\{href\}\/`\)/);
});

test("the loader never throws and does not call the database for visitors who are signed out", () => {
  const people = read("lib/people.ts");
  const body = people.slice(people.indexOf("export async function loadSuggestedProfiles"));
  assert.match(body, /isAuthenticated\) return \{ ok: true, people: \[\] \}/);
  assert.match(body, /catch \{\s*return \{ ok: false \};/);
  assert.match(body, /if \(!result\.ok\) return \{ ok: false \}/);
  assert.match(body, /callSocial<unknown>\("suggest_profiles"/);
  // The rail's version turns a failure into "nothing to show".
  assert.match(people.slice(people.indexOf("export async function fetchSuggestedProfiles")), /result\.ok \? result\.people : \[\]/);
});

test("suggest_profiles leaves out the right people, is read only, is for signed-in people, and is in schema.sql verbatim", () => {
  const phase = read("supabase/schema-phase24.sql");
  const fn = phase.slice(phase.indexOf("create or replace function public.suggest_profiles"));
  assert.match(fn, /viewer uuid := public\.requesting_profile_id\(\)/);
  assert.match(fn, /if viewer is null then\s+return '\[\]'::jsonb/);
  assert.match(fn, /p\.deleted_at is null\s+and p\.deletion_status = 'active'\s+and p\.id <> viewer/);
  assert.match(fn, /not exists \(select 1 from mine where mine\.following_id = p\.id\)/);
  assert.match(fn, /not public\.users_are_blocked\(viewer, p\.id\)/);
  assert.match(fn, /pc\.kind in \('mute', 'restrict'\)/);
  // Only public profile fields come back.
  assert.doesNotMatch(fn, /email|clerk_user_id|bio|country/);
  // Read only: nothing is inserted, updated or deleted, and the pool is bounded.
  assert.doesNotMatch(fn, /\b(insert into|update public|delete from)\b/i);
  assert.match(fn, /limit 100/);
  // At most 30, for the Discover players page.
  assert.match(fn, /coalesce\(page_limit, 4\), 1\), 30\)/);
  assert.match(fn, /revoke all on function public\.suggest_profiles\(integer\) from public;/);
  assert.match(fn, /grant execute on function public\.suggest_profiles\(integer\) to authenticated;/);
  assert.doesNotMatch(fn, /to anon/);

  const schema = read("supabase/schema.sql");
  assert.ok(schema.includes(phase), "schema-phase24.sql is appended to schema.sql unchanged");
  assert.ok(schema.indexOf(phase) < schema.indexOf("-- Phase 25:"), "phase 25 comes after phase 24");
});
