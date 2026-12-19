import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Phase 28: view and watch counting (sessions, cooldown, caps) and the block-privacy fixes. Source checks always run; the
 * database checks run on a real Postgres engine (PGlite) over the actual schema.sql and are skipped when it is missing:
 *   npm i --no-save @electric-sql/pglite
 * PGlite is one connection, so it cannot run two transactions at once: concurrency is argued from the single-statement claim
 * (checked in the source tests below), not exercised here.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const schema = read("supabase/schema.sql");
const phase = read("supabase/schema-phase28.sql");
const code = phase.replace(/--.*$/gm, "");
const section = (from: string, to: string) => code.slice(code.indexOf(from), code.indexOf(to));

test("phase 28 is in schema.sql unchanged and creates only the intended objects", () => {
  // Appended unchanged; anything after it is a later phase (29 and on), so this stays true as phases are added.
  const at = schema.indexOf(phase);
  assert.ok(at >= 0, "schema-phase28.sql is appended to schema.sql unchanged");
  assert.ok(schema.length === at + phase.length || /^-- Phase (29|[3-9]\d):/.test(schema.slice(at + phase.length)), "only later phases follow it");
  assert.ok(schema.indexOf("-- Phase 27:") < schema.indexOf("-- Phase 28:"));
  assert.deepEqual(code.match(/create or replace function public\.\w+/g)?.sort(), [
    "create or replace function public.claim_rate_slot",
    "create or replace function public.is_blocked_with",
    "create or replace function public.profile_relationship",
    "create or replace function public.purge_visitor_slots",
    "create or replace function public.record_clip_view",
    "create or replace function public.record_clip_watch",
    "create or replace function public.record_view_session",
    "create or replace function public.record_watch_session",
  ].sort());
  assert.deepEqual(code.match(/create policy \w+/g)?.sort(), [
    "create policy clips_select_public",
    "create policy comments_select",
    "create policy follows_insert_own",
    "create policy follows_select",
    "create policy likes_insert_own",
    "create policy likes_select",
  ]);
  assert.equal(code.match(/drop policy if exists/g)?.length, 6, "every policy is dropped only to be recreated");
  assert.equal(code.match(/create index/g)?.length, 1);
  assert.match(code, /create index if not exists rate_limits_visitor_window_idx\s+on public\.rate_limits \(window_start\)\s+where bucket like 'v:%'/);
  assert.doesNotMatch(code, /drop (table|function|index|column|trigger)|truncate|alter table|update public\.(?!clips)|insert into public\.(?!rate_limits|clip_watch_events|clip_views)/i);
});

test("the only delete is the bounded purge of expired rows with the 'v:' prefix", () => {
  const deletes = code.match(/delete from[\s\S]*?;/g) ?? [];
  assert.equal(deletes.length, 1);
  assert.match(deletes[0], /delete from public\.rate_limits/);
  assert.match(deletes[0], /old\.bucket like 'v:%'/);
  assert.match(deletes[0], /window_start < now\(\) - interval '1 day'/);
  assert.match(deletes[0], /limit 200/);
  const purge = section("function public.purge_visitor_slots", "function public.record_view_session");
  assert.match(purge, /random\(\) >= 0\.02/);
  assert.match(purge, /security definer\s+set search_path = public/);
});

test("every new or replaced security definer function sets search_path, and the claim is one atomic statement", () => {
  const functions = code.split(/create or replace function /).slice(1);
  assert.equal(functions.length, 8);
  for (const fn of functions) {
    assert.match(fn, /security definer\s+set search_path = public/, fn.split("(")[0]);
  }
  const claim = functions.find((fn) => fn.startsWith("public.claim_rate_slot"))!;
  assert.match(claim, /insert into public\.rate_limits as r/);
  assert.match(claim, /on conflict \(bucket\) do update/);
  assert.match(claim, /returning r\.hit_count into claimed/);
  assert.doesNotMatch(claim, /for update|select .* from public\.rate_limits/i, "no read-then-write");
});

test("grants: the counting functions are service-role only, the helpers are internal, is_blocked_with is for clients", () => {
  assert.match(code, /revoke all on function public\.claim_rate_slot\(text, integer, integer\) from public, anon, authenticated;/);
  assert.match(code, /revoke all on function public\.purge_visitor_slots\(\) from public, anon, authenticated;/);
  assert.doesNotMatch(code, /grant execute on function public\.(claim_rate_slot|purge_visitor_slots)/);
  assert.match(code, /grant execute on function public\.record_view_session\(uuid, text, text, text\) to service_role;/);
  assert.match(code, /grant execute on function public\.record_watch_session\(uuid, text, text, text, integer\) to service_role;/);
  assert.match(code, /grant execute on function public\.record_clip_view\(uuid, text\) to service_role;/);
  assert.match(code, /grant execute on function public\.record_clip_watch\(uuid, text, integer\) to service_role;/);
  assert.match(code, /grant execute on function public\.is_blocked_with\(uuid\) to anon, authenticated;/);
  assert.match(code, /grant execute on function public\.profile_relationship\(uuid\) to anon, authenticated;/);
  assert.match(code, /revoke all on function public\.users_are_blocked\(uuid, uuid\) from public, anon, authenticated;/);
  assert.doesNotMatch(code, /grant execute on function public\.users_are_blocked/);
  assert.doesNotMatch(code, /grant execute on function public\.record_(view|watch|clip)_\w+\([^)]*\) to (anon|authenticated)/);
});

test("is_blocked_with takes one argument and reads the caller from the verified token only", () => {
  const fn = section("function public.is_blocked_with", "drop policy if exists clips_select_public");
  assert.match(fn, /is_blocked_with\(other uuid\)/);
  assert.match(fn, /public\.requesting_profile_id\(\)/);
  assert.doesNotMatch(fn, /current_setting|set_config|auth\.uid|request\.jwt/, "identity only through requesting_profile_id()");
});

test("the limits are the documented numbers, and there is no once-a-day rule", () => {
  const view = section("function public.record_view_session", "function public.record_watch_session");
  assert.match(view, /cooldown := least\(greatest\(coalesce\(clip_duration, 60\), 60\), 300\)/, "one clip length, 1 to 5 minutes");
  assert.match(view, /claim_rate_slot\('v:actorview:' \|\| actor, 300, 3600\)/);
  assert.match(view, /claim_rate_slot\('v:ipview:' \|\| ip_key, 1500, 3600\)/);
  assert.match(view, /claim_rate_slot\('v:ipclipview:' \|\| ip_key \|\| ':' \|\| target::text, 300, 3600\)/);
  assert.match(view, /claim_rate_slot\('v:clipview:' \|\| target::text, 3000, 3600\)/);
  assert.match(view, /claim_rate_slot\(seen, 1, cooldown\)/);
  assert.doesNotMatch(view, /86400|24 hours|interval '1 day'|date_trunc|current_date/, "no calendar-day or 24 hour rule");
  const watch = section("function public.record_watch_session", "function public.record_clip_view");
  assert.match(watch, /claim_rate_slot\('v:watch:' \|\| target::text \|\| ':' \|\| actor, 30, 3600\)/);
  assert.match(watch, /claim_rate_slot\('v:actorwatch:' \|\| actor, 600, 3600\)/);
  assert.match(watch, /claim_rate_slot\('v:ipwatch:' \|\| ip_key, 1200, 3600\)/);
  assert.match(watch, /claim_rate_slot\('v:clipwatch:' \|\| target::text, 3000, 3600\)/);
  assert.match(watch, /least\(seconds, 21600, coalesce\(clip_duration \* 10, 21600\)\)/, "the seconds cap is the one the signed-in path always had");
  assert.doesNotMatch(watch, /views_count/, "watch sessions never touch the public view count");
});

type Db = {
  exec: (sql: string) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  close: () => Promise<void>;
};
const opened: Array<Promise<Db | null>> = [];
function openDb(sql: string): Promise<Db | null> {
  const promise = (async () => {
    try {
      const name = "@electric-sql/pglite";
      const mod = (await import(name)) as { PGlite: new () => Db };
      const db = new mod.PGlite();
      await db.exec(`
        create role anon nologin; create role authenticated nologin; create role service_role nologin;
        create schema auth;
        create function auth.jwt() returns jsonb language sql stable as
          $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
        grant usage on schema auth to anon, authenticated;
      `);
      await db.exec(sql.replace(/create extension if not exists pgcrypto;/g, ""));
      // Test database only: lets the INSERT policies run (production writes go through functions, not table inserts).
      await db.exec("grant insert on public.likes, public.follows to authenticated;");
      return db;
    } catch (error) {
      if (error instanceof Error && /Cannot find|ERR_MODULE_NOT_FOUND/.test(error.message)) return null;
      throw error;
    }
  })();
  opened.push(promise);
  return promise;
}
const current = openDb(schema);
const schemaBefore = schema.slice(0, schema.indexOf(phase)); // everything before phase 28
const baseline = openDb(schemaBefore);
after(async () => {
  for (const promise of opened) await (await promise)?.close();
});

let counter = 0;
type User = { id: string; sub: string; username: string };
async function newUser(db: Db, name: string): Promise<User> {
  counter += 1;
  const username = `${name}${counter}`.toLowerCase();
  const sub = `user_${username}`;
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, name, username]);
  return { id: rows[0].id as string, sub, username };
}
async function newClip(db: Db, owner: User, title: string, options: { visibility?: string; status?: string; duration?: number | null } = {}) {
  const { rows } = await db.query(
    "insert into public.clips (user_id, title, status, visibility, duration) values ($1, $2, $3, $4, $5) returning id",
    [owner.id, title, options.status ?? "published", options.visibility ?? "public", options.duration ?? null],
  );
  return rows[0].id as string;
}
async function as<T>(db: Db, who: User | null, role: "anon" | "authenticated" | "service_role", run: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claims', $1, false)", [who ? JSON.stringify({ sub: who.sub }) : "{}"]);
  await db.exec(`set role ${role}`);
  try {
    return await run();
  } finally {
    await db.exec("reset role");
  }
}
/** "ok", "rls" (row-level security refused it), "denied" (no privilege), or the message. */
async function attempt(_db: Db, run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/row-level security/.test(message)) return "rls";
    if (/permission denied/.test(message)) return "denied";
    return message;
  }
}

const hex = (n: number) => n.toString(16).padStart(64, "0");
const num = (rows: Array<Record<string, unknown>>, key = "n") => Number(rows[0][key]);
const views = async (db: Db, clip: string) => num((await db.query("select views_count from public.clips where id = $1", [clip])).rows, "views_count");
const events = async (db: Db, clip: string) => num((await db.query("select count(*)::int as n from public.clip_watch_events where clip_id = $1", [clip])).rows);
const uniqueViewers = async (db: Db, clip: string) => num((await db.query("select count(*)::int as n from public.clip_views where clip_id = $1", [clip])).rows);
type Who = { user?: User | null; visitor?: number | null; ip?: number | null };
/** A signed-out visitor by default: who.visitor / who.ip are the hash seeds. */
const view = async (db: Db, clip: string, who: Who) =>
  (await as(db, null, "service_role", () =>
    db.query("select public.record_view_session($1, $2, $3, $4) as r", [clip, who.user?.sub ?? null, who.visitor == null ? null : hex(who.visitor), who.ip == null ? null : hex(who.ip)]),
  )).rows[0].r as boolean;
const watch = async (db: Db, clip: string, who: Who, seconds: number) =>
  (await as(db, null, "service_role", () =>
    db.query("select public.record_watch_session($1, $2, $3, $4, $5) as r", [clip, who.user?.sub ?? null, who.visitor == null ? null : hex(who.visitor), who.ip == null ? null : hex(who.ip), seconds]),
  )).rows[0].r as boolean;
const slot = async (db: Db, bucket: string) => (await db.query("select window_start, hit_count from public.rate_limits where bucket = $1", [bucket])).rows[0];
const seed = (db: Db, bucket: string, hits: number, agoSeconds: number) =>
  db.query(
    "insert into public.rate_limits (bucket, window_start, hit_count) values ($1, now() - ($3 || ' seconds')::interval, $2) on conflict (bucket) do update set window_start = excluded.window_start, hit_count = excluded.hit_count",
    [bucket, hits, agoSeconds],
  );
const ago = (db: Db, bucket: string, seconds: number) => db.query("update public.rate_limits set window_start = now() - ($2 || ' seconds')::interval where bucket = $1", [bucket, seconds]);

test("a signed-out playback session counts once, and duplicates, refreshes and remounts inside the cooldown add nothing", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Owner");
  const clip = await newClip(db, owner, "views one");
  assert.equal(await view(db, clip, { visitor: 1, ip: 100 }), true);
  assert.equal(await views(db, clip), 1);
  for (let i = 0; i < 25; i += 1) assert.equal(await view(db, clip, { visitor: 1, ip: 100 }), false, "a duplicate or refresh of the same session");
  assert.equal(await views(db, clip), 1, "25 duplicates added nothing");
  assert.equal(await view(db, clip, { visitor: 2, ip: 100 }), true, "another device on the same address counts");
  assert.equal(await views(db, clip), 2);
  const other = await newClip(db, owner, "views two");
  assert.equal(await view(db, other, { visitor: 1, ip: 100 }), true, "the same visitor on another clip counts there");
});

test("the cooldown is one clip length, between one and five minutes, and replays after it count again", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Cooldown");
  const cases: Array<[string, number | null, number]> = [["short", 10, 60], ["unknown length", null, 60], ["two minutes", 120, 120], ["very long", 1000, 300]];
  for (const [label, duration, cooldown] of cases) {
    const clip = await newClip(db, owner, `cooldown ${label}`, { duration });
    const bucket = `v:play:${clip}:a:${hex(7)}`;
    assert.equal(await view(db, clip, { visitor: 7, ip: 800 }), true, label);
    await ago(db, bucket, cooldown - 1);
    assert.equal(await view(db, clip, { visitor: 7, ip: 800 }), false, `${label}: ${cooldown - 1}s after the last counted view`);
    await ago(db, bucket, cooldown + 1);
    assert.equal(await view(db, clip, { visitor: 7, ip: 800 }), true, `${label}: ${cooldown + 1}s after it`);
    await ago(db, bucket, cooldown + 1);
    assert.equal(await view(db, clip, { visitor: 7, ip: 800 }), true, `${label}: a third session`);
    assert.equal(await views(db, clip), 3, `${label}: three real sessions, three views`);
  }
});

test("there is no once-a-day rule: a visitor who comes back later watches again and it counts", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const clip = await newClip(db, await newUser(db, "Returning"), "returning", { duration: 30 });
  assert.equal(await view(db, clip, { visitor: 9, ip: 900 }), true);
  await ago(db, `v:play:${clip}:a:${hex(9)}`, 90);
  assert.equal(await view(db, clip, { visitor: 9, ip: 900 }), true, "90 seconds later");
  await ago(db, `v:play:${clip}:a:${hex(9)}`, 3 * 3600);
  assert.equal(await view(db, clip, { visitor: 9, ip: 900 }), true, "three hours later");
  assert.equal(await views(db, clip), 3);
});

test("signed-in people count the same way, by account, and the creator's own sessions count too", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Creator");
  const fan = await newUser(db, "Fan");
  const second = await newUser(db, "Second");
  const clip = await newClip(db, owner, "signed in", { duration: 20 });
  assert.equal(await view(db, clip, { user: fan, ip: 1 }), true);
  assert.equal(await view(db, clip, { user: fan, ip: 1 }), false, "a duplicate request");
  assert.equal(await view(db, clip, { user: fan, ip: 2 }), false, "the same account on another device and address is the same viewer");
  assert.equal(await view(db, clip, { user: fan, visitor: 5, ip: 3 }), false, "a visitor value is ignored for a signed-in person");
  assert.equal(await view(db, clip, { user: second, ip: 1 }), true, "another account on the same address counts");
  assert.equal(await view(db, clip, { user: owner, ip: 4 }), true, "the creator watching their own clip counts");
  assert.equal(await views(db, clip), 3);
  await ago(db, `v:play:${clip}:u:${fan.id}`, 61);
  await ago(db, `v:play:${clip}:u:${owner.id}`, 61);
  assert.equal(await view(db, clip, { user: fan, ip: 1 }), true, "a replay after the cooldown");
  assert.equal(await view(db, clip, { user: owner, ip: 4 }), true, "the creator's replay");
  assert.equal(await views(db, clip), 5, "five sessions");
  assert.equal(await uniqueViewers(db, clip), 3, "unique signed-in viewers stay one row per person, separate from the count");
  assert.equal(await events(db, clip), 0, "views never create watch sessions");
});

test("a signed-in person is still counted when no address key is available; a signed-out visitor is not", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "NoKey");
  const fan = await newUser(db, "NoKeyFan");
  const clip = await newClip(db, owner, "no key");
  assert.equal(await view(db, clip, { user: fan, ip: null }), true, "signed in, no ip_key: the address caps are skipped");
  assert.equal(await view(db, clip, { visitor: null, ip: 5 }), false, "no account and no visitor: nobody to count");
  assert.equal(await view(db, clip, { visitor: null, ip: null }), false);
  assert.equal(await view(db, clip, { user: { id: "", sub: "user_unknown", username: "" }, visitor: null, ip: 5 }), false, "an unknown account without a visitor");
  assert.equal(await view(db, clip, { user: { id: "", sub: "user_unknown", username: "" }, visitor: 77, ip: 5 }), true, "an unknown account falls back to the visitor");
  await db.query("update public.profiles set deletion_status = 'deleted' where id = $1", [fan.id]);
  assert.equal(await view(db, clip, { user: fan, visitor: 78, ip: 6 }), true, "a deleted account is a visitor, as before");
  await db.query("update public.profiles set deletion_status = 'active' where id = $1", [fan.id]);
  assert.equal(await views(db, clip), 3);
});

test("caps stop automation without starting the viewer's cooldown, and reset after their hour", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Capped");
  const clip = await newClip(db, owner, "caps");
  await seed(db, `v:actorview:a:${hex(21)}`, 300, 10);
  assert.equal(await view(db, clip, { visitor: 21, ip: 300 }), false, "a viewer already at 300 views this hour");
  assert.equal(await slot(db, `v:play:${clip}:a:${hex(21)}`), undefined, "a refused visit does not start the cooldown");
  assert.equal((await slot(db, `v:actorview:a:${hex(21)}`)).hit_count, 300, "the counter stops at the cap");
  await seed(db, `v:ipview:${hex(301)}`, 1500, 10);
  assert.equal(await view(db, clip, { visitor: 22, ip: 301 }), false, "an address at 1500 views this hour");
  assert.equal(await view(db, clip, { visitor: 22, ip: 302 }), true, "another address is unaffected");
  await seed(db, `v:ipview:${hex(301)}`, 1500, 3601);
  assert.equal(await view(db, clip, { visitor: 23, ip: 301 }), true, "the next hour starts a fresh allowance");
  assert.equal((await slot(db, `v:ipview:${hex(301)}`)).hit_count, 1);
  await seed(db, `v:clipview:${clip}`, 3000, 10);
  assert.equal(await view(db, clip, { visitor: 24, ip: 303 }), false, "a clip at 3000 views this hour (circuit breaker)");
  assert.equal((await slot(db, `v:clipview:${clip}`)).hit_count, 3000);
  await seed(db, `v:clipview:${clip}`, 3000, 3601);
  assert.equal(await view(db, clip, { visitor: 24, ip: 303 }), true, "and it closes again the next hour");
  assert.equal(await views(db, clip), 3);
});

test("shared addresses: many devices behind one address count, while one address cannot pile onto one clip", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Shared");
  const clip = await newClip(db, owner, "shared");
  const elsewhere = await newClip(db, owner, "shared elsewhere");
  // A classroom: 40 devices, one public address, one clip.
  let counted = 0;
  for (let device = 0; device < 40; device += 1) if (await view(db, clip, { visitor: 1000 + device, ip: 400 })) counted += 1;
  assert.equal(counted, 40, "40 devices behind one address all count");
  // The same address rotating user agents (a script): the per-address-per-clip cap stops it.
  await seed(db, `v:ipclipview:${hex(400)}:${clip}`, 298, 5);
  const results = [];
  for (let i = 0; i < 5; i += 1) results.push(await view(db, clip, { visitor: 2000 + i, ip: 400 }));
  assert.deepEqual(results, [true, true, false, false, false], "stops at 300 per address per clip per hour");
  assert.equal(await view(db, elsewhere, { visitor: 3000, ip: 400 }), true, "the same address can still watch other clips");
  assert.equal(await views(db, clip), 42);
  // The whole address is limited too.
  await seed(db, `v:ipview:${hex(401)}`, 1499, 5);
  const wide = [];
  for (let i = 0; i < 3; i += 1) wide.push(await view(db, elsewhere, { visitor: 4000 + i, ip: 401 }));
  assert.deepEqual(wide, [true, false, false]);
});

test("rapid automation is bounded: a loop of requests, many visitors from one address, and a refresh storm", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Storm");
  const clip = await newClip(db, owner, "storm", { duration: 15 });
  // 500 requests from one browser in a row: the first counts, the other 499 are duplicates answered with a read.
  let counted = 0;
  for (let i = 0; i < 500; i += 1) if (await view(db, clip, { visitor: 50, ip: 500 })) counted += 1;
  assert.equal(counted, 1);
  assert.equal((await slot(db, `v:ipview:${hex(500)}`)).hit_count, 1, "duplicates never touched the address counter");
  assert.equal((await slot(db, `v:actorview:a:${hex(50)}`)).hit_count, 1);
  // The same from a signed-in account.
  const bot = await newUser(db, "Bot");
  let signedIn = 0;
  for (let i = 0; i < 200; i += 1) if (await view(db, clip, { user: bot, ip: 501 })) signedIn += 1;
  assert.equal(signedIn, 1);
  // A script that waits out the cooldown on every clip is held to 300 views an hour per viewer.
  await seed(db, `v:actorview:u:${bot.id}`, 299, 5);
  const clips = [];
  for (let i = 0; i < 3; i += 1) clips.push(await newClip(db, owner, `storm ${i}`));
  const swept = [];
  for (const id of clips) swept.push(await view(db, id, { user: bot, ip: 501 }));
  assert.deepEqual(swept, [true, false, false]);
});

test("views and watch sessions are refused for clips a stranger cannot open, and for malformed keys", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Hidden");
  const priv = await newClip(db, owner, "private", { visibility: "private" });
  const draft = await newClip(db, owner, "draft", { status: "pending" });
  const unlisted = await newClip(db, owner, "unlisted", { visibility: "unlisted" });
  assert.equal(await view(db, priv, { visitor: 31, ip: 600 }), false);
  assert.equal(await view(db, draft, { visitor: 31, ip: 600 }), false);
  assert.equal(await watch(db, priv, { visitor: 31, ip: 600 }, 30), false);
  assert.equal(await views(db, priv), 0);
  assert.equal(await events(db, priv), 0);
  assert.equal(await slot(db, `v:ipview:${hex(600)}`), undefined, "no write for a clip nobody may open");
  assert.equal(await view(db, unlisted, { visitor: 31, ip: 600 }), true, "unlisted clips count, as before");
  const stranger = await newUser(db, "HiddenStranger");
  assert.equal(await view(db, priv, { user: stranger, ip: 601 }), false, "a signed-in stranger cannot count a private clip either");
  assert.equal(await view(db, priv, { user: owner, ip: 602 }), true, "the creator opening their own private clip counts, as it always did");
  const clip = await newClip(db, owner, "keys");
  const call = async (sql: string, params: unknown[]) => (await as(db, null, "service_role", () => db.query(sql, params))).rows[0].r;
  const v = "select public.record_view_session($1, null, $2, $3) as r";
  assert.equal(await call(v, [clip, "nothex", hex(1)]), false);
  assert.equal(await call(v, [clip, hex(1), "nothex"]), false);
  assert.equal(await call(v, [clip, "A".repeat(64), hex(1)]), false, "upper case is not a hash");
  assert.equal(await call(v, [clip, hex(1).slice(1), hex(1)]), false, "63 characters");
  assert.equal(await call(v, [null, hex(1), hex(1)]), false);
  const w = "select public.record_watch_session($1, null, $2, $3, $4) as r";
  assert.equal(await call(w, [clip, hex(1), hex(1), 0]), false);
  assert.equal(await call(w, [clip, hex(1), hex(1), -5]), false);
  assert.equal(await call(w, [clip, hex(1), hex(1), null]), false);
  assert.equal(await call(w, [clip, null, hex(1), 5]), false, "no account and no visitor");
  assert.equal(await views(db, clip), 0);
  assert.equal(await events(db, clip), 0);
});

test("watch sessions and watch time: separate from views, capped per viewer, address and clip, signed in or out", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Watched");
  const fan = await newUser(db, "WatchFan");
  const clip = await newClip(db, owner, "watch", { duration: 10 });
  assert.equal(await watch(db, clip, { visitor: 41, ip: 600 }, 5_000), true);
  const row = (await db.query("select viewer_id, watch_seconds from public.clip_watch_events where clip_id = $1", [clip])).rows[0];
  assert.equal(row.viewer_id, null);
  assert.equal(row.watch_seconds, 100, "least(seconds, 21600, duration * 10), the cap the signed-in path always had");
  assert.equal(await views(db, clip), 0, "watch sessions never change the public view count");
  assert.equal(await watch(db, clip, { user: fan, ip: 610 }, 7), true);
  const mine = (await db.query("select viewer_id, watch_seconds from public.clip_watch_events where clip_id = $1 and viewer_id is not null", [clip])).rows;
  assert.deepEqual(mine.map((r) => [r.viewer_id, r.watch_seconds]), [[fan.id, 7]], "a signed-in session keeps its viewer");
  for (let i = 0; i < 29; i += 1) assert.equal(await watch(db, clip, { visitor: 41, ip: 600 }, 3), true);
  assert.equal(await watch(db, clip, { visitor: 41, ip: 600 }, 3), false, "the 31st session in the hour by one visitor");
  assert.equal(await watch(db, clip, { visitor: 42, ip: 600 }, 3), true, "another visitor");
  for (let i = 0; i < 29; i += 1) await watch(db, clip, { user: fan, ip: 610 }, 3);
  assert.equal(await watch(db, clip, { user: fan, ip: 611 }, 3), false, "a signed-in account is capped by account, not by device or address");
  await seed(db, `v:ipwatch:${hex(601)}`, 1200, 10);
  assert.equal(await watch(db, clip, { visitor: 43, ip: 601 }, 3), false, "address at 1200");
  assert.equal((await slot(db, `v:ipwatch:${hex(601)}`)).hit_count, 1200, "the address counter stops at its cap");
  for (let i = 0; i < 30; i += 1) await watch(db, clip, { visitor: 46, ip: 604 }, 3);
  const before = (await slot(db, `v:ipwatch:${hex(604)}`)).hit_count;
  for (let i = 0; i < 50; i += 1) assert.equal(await watch(db, clip, { visitor: 46, ip: 604 }, 3), false);
  assert.equal((await slot(db, `v:ipwatch:${hex(604)}`)).hit_count, before, "refused repeats cost a shared address nothing");
  await seed(db, `v:clipwatch:${clip}`, 3000, 10);
  assert.equal(await watch(db, clip, { visitor: 44, ip: 602 }, 3), false, "clip at 3000");
  await seed(db, `v:clipwatch:${clip}`, 1, 3601);
  await seed(db, `v:watch:${clip}:a:${hex(41)}`, 30, 3601);
  assert.equal(await watch(db, clip, { visitor: 41, ip: 600 }, 3), true, "an hour later the visitor can record again");
  const none = await newClip(db, owner, "no duration");
  assert.equal(await watch(db, none, { visitor: 45, ip: 603 }, 99_999), true);
  assert.equal((await db.query("select watch_seconds from public.clip_watch_events where clip_id = $1", [none])).rows[0].watch_seconds, 21600);
});

test("the previous app version's calls still work between the SQL and the deploy: signed in as before, signed out bounded", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Legacy");
  const fan = await newUser(db, "LegacyFan");
  const second = await newUser(db, "LegacySecond");
  const clip = await newClip(db, owner, "legacy", { duration: 20 });
  const old = (call: string, params: unknown[]) => as(db, null, "service_role", () => db.query(call, params));
  for (let i = 0; i < 3; i += 1) await old("select public.record_clip_view($1, $2)", [clip, fan.sub]);
  assert.equal(await views(db, clip), 1, "a signed-in person counts once per clip (clip_views), as before");
  await old("select public.record_clip_view($1, $2)", [clip, second.sub]);
  assert.equal(await views(db, clip), 2);
  assert.equal(await uniqueViewers(db, clip), 2);
  assert.equal(await slot(db, `v:legacyview:${clip}`), undefined, "signed-in calls never touch the signed-out bound");
  await old("select public.record_clip_watch($1, $2, $3)", [clip, fan.sub, 15]);
  await old("select public.record_clip_watch($1, $2, $3)", [clip, fan.sub, 15]);
  const mine = (await db.query("select count(*)::int as n, sum(watch_seconds)::int as s from public.clip_watch_events where clip_id = $1 and viewer_id = $2", [clip, fan.id])).rows[0];
  assert.deepEqual([mine.n, mine.s], [2, 30]);
  await old("select public.record_clip_view($1, $2)", [clip, null]);
  await old("select public.record_clip_view($1, $2)", [clip, null]);
  assert.equal(await views(db, clip), 3, "the old signed-out call counts once per 10 minutes per clip");
  await ago(db, `v:legacyview:${clip}`, 601);
  await old("select public.record_clip_view($1, $2)", [clip, null]);
  assert.equal(await views(db, clip), 4);
  for (let i = 0; i < 40; i += 1) await old("select public.record_clip_watch($1, $2, $3)", [clip, null, 5]);
  assert.equal(num((await db.query("select count(*)::int as n from public.clip_watch_events where clip_id = $1 and viewer_id is null", [clip])).rows), 30);
});

test("creator Insights and Trending keep working: views, unique viewers, watch sessions and watch time stay separate", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Insights");
  const fan = await newUser(db, "InsightFan");
  const hot = await newClip(db, owner, "insights hot", { duration: 30 });
  const cold = await newClip(db, owner, "insights cold", { duration: 30 });
  for (let i = 0; i < 5; i += 1) await view(db, hot, { visitor: 5000 + i, ip: 700 + i });
  await view(db, hot, { user: fan, ip: 720 });
  await view(db, cold, { visitor: 6000, ip: 710 });
  await watch(db, hot, { visitor: 5000, ip: 700 }, 20);
  await watch(db, hot, { visitor: 5001, ip: 701 }, 10);
  await watch(db, hot, { user: fan, ip: 720 }, 30);
  const insights = await as(db, owner, "authenticated", async () => (await db.query("select public.clip_insights($1, 30) as r", [hot])).rows[0].r as Record<string, unknown>);
  const cur = insights.current as Record<string, number>;
  assert.equal(cur.plays, 3, "watch sessions: two signed-out and one signed-in");
  assert.equal(cur.viewers, 1, "unique viewers are signed-in people only, as before");
  assert.equal(cur.watch_seconds, 60);
  assert.equal(insights.lifetime_views, 6, "the public view count is its own number");
  const feed = await as(db, null, "anon", async () => (await db.query("select public.list_feed('trending', null, null, null, 50) as r")).rows[0].r as { clips: Array<{ title: string; views_count: number }> });
  const titles = feed.clips.map((c) => c.title).filter((title) => title.startsWith("insights"));
  assert.deepEqual(titles, ["insights hot", "insights cold"], "more counted views rank higher in Trending");
  assert.equal(feed.clips.find((c) => c.title === "insights hot")?.views_count, 6);
  const stranger = await as(db, fan, "authenticated", () => attempt(db, () => db.query("select public.clip_insights($1, 30)", [hot])));
  assert.match(stranger, /not allowed/, "Insights are still the owner's alone");
});

test("playback authorization is untouched by the view changes", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Playback");
  const clip = await newClip(db, owner, "playback");
  const priv = await newClip(db, owner, "playback private", { visibility: "private" });
  for (const id of [clip, priv]) await db.query("update public.clips set r2_object_key = $2 where id = $1", [id, `clips/${owner.id}/${id}.mp4`]);
  const row = async (id: string, who: User | null) =>
    (await as(db, null, "service_role", () => db.query("select public.authorize_clip_playback($1, $2) as r", [id, who?.sub ?? null]))).rows[0].r;
  assert.ok(await row(clip, null), "a public clip is playable signed out");
  assert.equal(await row(priv, null), null, "a private clip is not");
  assert.ok(await row(priv, owner), "its owner can");
});

test("expired 'v:' rows are purged in small batches and nothing else is", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  for (let i = 0; i < 250; i += 1) await seed(db, `v:purge:${i}`, 1, 2 * 86400);
  await seed(db, "v:purge:fresh", 1, 60);
  await seed(db, "v:purge:recent", 1, 3600 * 12);
  await seed(db, "user_keep:like", 1, 3 * 86400);
  await db.exec("select setseed(0.42)");
  let calls = 0;
  const remaining = async () => num((await db.query("select count(*)::int as n from public.rate_limits where bucket like 'v:purge:%' and window_start < now() - interval '1 day'")).rows);
  const first = await remaining();
  while ((await remaining()) === first && calls < 1000) {
    await db.query("select public.purge_visitor_slots()");
    calls += 1;
  }
  assert.ok(calls < 1000, "the purge runs now and then");
  assert.equal(first - (await remaining()), 200, "one purge removes at most 200 rows");
  while ((await remaining()) > 0 && calls < 5000) {
    await db.query("select public.purge_visitor_slots()");
    calls += 1;
  }
  assert.equal(await remaining(), 0);
  assert.ok(await slot(db, "v:purge:fresh"), "a fresh row stays");
  assert.ok(await slot(db, "v:purge:recent"), "a row under a day old stays");
  assert.ok(await slot(db, "user_keep:like"), "rows of other kinds are never purged");
});

test("claim_rate_slot is atomic in one statement, stops at its cap and restarts after its span", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const claim = async (bucket: string, cap: number, span: number) => (await db.query("select public.claim_rate_slot($1, $2, $3) as r", [bucket, cap, span])).rows[0].r;
  assert.deepEqual([await claim("v:t:a", 3, 60), await claim("v:t:a", 3, 60), await claim("v:t:a", 3, 60), await claim("v:t:a", 3, 60), await claim("v:t:a", 3, 60)], [true, true, true, false, false]);
  assert.equal((await slot(db, "v:t:a")).hit_count, 3, "the counter does not grow past the cap");
  await ago(db, "v:t:a", 61);
  assert.equal(await claim("v:t:a", 3, 60), true);
  assert.equal((await slot(db, "v:t:a")).hit_count, 1);
  assert.equal(await claim("v:t:b", 0, 60), false);
  assert.equal(await claim("v:t:b", 1, 0), false);
  assert.equal(await claim(null as unknown as string, 1, 60), false);
  assert.equal(await slot(db, "v:t:b"), undefined);
});

test("permissions: nobody but the owner and service role can reach the counting functions or the helpers", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const can = async (role: string, fn: string) => (await db.query("select has_function_privilege($1, $2, 'execute') as ok", [role, fn])).rows[0].ok as boolean;
  const expected: Array<[string, { anon: boolean; authenticated: boolean; service_role: boolean }]> = [
    ["public.record_view_session(uuid, text, text, text)", { anon: false, authenticated: false, service_role: true }],
    ["public.record_watch_session(uuid, text, text, text, integer)", { anon: false, authenticated: false, service_role: true }],
    ["public.record_clip_view(uuid, text)", { anon: false, authenticated: false, service_role: true }],
    ["public.record_clip_watch(uuid, text, integer)", { anon: false, authenticated: false, service_role: true }],
    ["public.claim_rate_slot(text, integer, integer)", { anon: false, authenticated: false, service_role: false }],
    ["public.purge_visitor_slots()", { anon: false, authenticated: false, service_role: false }],
    ["public.is_blocked_with(uuid)", { anon: true, authenticated: true, service_role: false }],
    ["public.profile_relationship(uuid)", { anon: true, authenticated: true, service_role: false }],
    ["public.users_are_blocked(uuid, uuid)", { anon: false, authenticated: false, service_role: false }],
  ];
  for (const [fn, roles] of expected) {
    for (const [role, ok] of Object.entries(roles)) assert.equal(await can(role, fn), ok, `${role} execute ${fn}`);
  }
  const clip = await newClip(db, await newUser(db, "Direct"), "direct");
  for (const role of ["anon", "authenticated"] as const) {
    for (const [sql, params] of [
      ["select public.record_view_session($1, null, $2, $3)", [clip, hex(1), hex(1)]],
      ["select public.record_view_session($1, 'user_x', null, null)", [clip]],
      ["select public.record_watch_session($1, null, $2, $3, 5)", [clip, hex(1), hex(1)]],
      ["select public.record_clip_view($1, null)", [clip]],
      ["select public.claim_rate_slot('v:direct', 1, 60)", []],
      ["select public.users_are_blocked($1, $1)", [clip]],
    ] as Array<[string, unknown[]]>) {
      const outcome: string = await as<string>(db, null, role, () => attempt(db, () => db.query(sql, params)));
      assert.equal(outcome, "denied", `${role}: ${sql}`);
    }
  }
  assert.equal(await views(db, clip), 0, "no direct call changed a count");
  // No overloads: every function in this phase has exactly one signature.
  const names = ["claim_rate_slot", "purge_visitor_slots", "record_view_session", "record_watch_session", "record_clip_view", "record_clip_watch", "is_blocked_with", "profile_relationship"];
  const { rows } = await db.query("select proname, count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and proname = any($1) group by proname", [names]);
  assert.deepEqual(rows.map((r) => r.n), names.map(() => 1));
});

test("running phase 28 a second time changes nothing and breaks nothing", async (t) => {
  const db = await openDb(schema);
  if (!db) return t.skip("PGlite is not installed");
  await db.exec(phase);
  await db.exec(phase);
  const owner = await newUser(db, "Twice");
  const clip = await newClip(db, owner, "twice");
  assert.equal(await view(db, clip, { visitor: 1, ip: 1 }), true);
  assert.equal(await view(db, clip, { visitor: 1, ip: 1 }), false);
  const { rows } = await db.query("select polname from pg_policy where polrelid in ('public.clips'::regclass, 'public.likes'::regclass, 'public.comments'::regclass, 'public.follows'::regclass) and polname = any($1) order by 1", [
    ["clips_select_public", "likes_select", "likes_insert_own", "comments_select", "follows_select", "follows_insert_own"],
  ]);
  assert.equal(rows.length, 6, "each policy exists exactly once");
});

// ---------------------------------------------------------------------------------------------------------------------
// Block privacy: the six policies behave exactly as before, definer functions still see blocks, and the probe is closed.
// ---------------------------------------------------------------------------------------------------------------------

async function blockScenario(db: Db) {
  const [a, b, c] = [await newUser(db, "Alice"), await newUser(db, "Bob"), await newUser(db, "Cara")];
  const name = new Map<string, string>([[a.id, "A"], [b.id, "B"], [c.id, "C"]]);
  const clipA = await newClip(db, a, "clip of A");
  const clipB = await newClip(db, b, "clip of B");
  const clipC = await newClip(db, c, "clip of C");
  const clipName = new Map<string, string>([[clipA, "cA"], [clipB, "cB"], [clipC, "cC"]]);
  await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [a.id, b.id]);
  for (const [user, clip] of [[c, clipA], [a, clipC], [b, clipC]] as Array<[User, string]>) {
    await db.query("insert into public.likes (user_id, clip_id) values ($1, $2)", [user.id, clip]);
  }
  for (const [user, clip, text] of [[c, clipA, "C on cA"], [b, clipC, "B on cC"], [a, clipC, "A on cC"]] as Array<[User, string, string]>) {
    await db.query("insert into public.comments (user_id, clip_id, content) values ($1, $2, $3)", [user.id, clip, text]);
  }
  for (const [follower, following] of [[c, a], [b, c], [a, c]] as Array<[User, User]>) {
    await db.query("insert into public.follows (follower_id, following_id) values ($1, $2)", [follower.id, following.id]);
  }
  const people: Array<[string, User | null]> = [["A", a], ["B", b], ["C", c], ["anon", null]];
  const seen: Record<string, Record<string, string[]>> = {};
  for (const [label, who] of people) {
    const role = who ? "authenticated" : "anon";
    await as(db, who, role, async () => {
      // A direct table read can be refused for the role itself (signed-out visitors have no table access to profiles, which
      // the clips policy reads); that refusal is part of the observation, and it is the same before and after phase 28.
      const list = async (sql: string, map: (row: Record<string, unknown>) => string) => {
        try {
          return (await db.query(sql)).rows.map(map).sort();
        } catch (error) {
          return [`error: ${(error instanceof Error ? error.message : String(error)).replace(/ for table .*/, "")}`];
        }
      };
      seen[label] = {
        clips: await list("select id from public.clips", (r) => clipName.get(r.id as string) ?? "?"),
        ...(who
          ? {
              likes: await list("select user_id, clip_id from public.likes", (r) => `${name.get(r.user_id as string)}>${clipName.get(r.clip_id as string)}`),
              comments: await list("select content from public.comments", (r) => r.content as string),
              follows: await list("select follower_id, following_id from public.follows", (r) => `${name.get(r.follower_id as string)}>${name.get(r.following_id as string)}`),
            }
          : {}),
        feed: ((await db.query("select public.list_feed('foryou', null, null, null, 50) as r")).rows[0].r as { clips: Array<{ title: string }> }).clips.map((x) => x.title).sort(),
        profile: [(await db.query("select public.get_public_profile($1) as r", [a.username])).rows[0].r ? "visible" : "null"],
      };
    });
  }
  const tries: Record<string, string> = {};
  const insertLike = (who: User, clip: string) => as(db, who, "authenticated", () => attempt(db, () => db.query("insert into public.likes (user_id, clip_id) values ($1, $2)", [who.id, clip])));
  const insertFollow = (who: User, target: User) => as(db, who, "authenticated", () => attempt(db, () => db.query("insert into public.follows (follower_id, following_id) values ($1, $2)", [who.id, target.id])));
  tries["B likes cA (A blocked B)"] = await insertLike(b, clipA);
  tries["A likes cB (A blocked B)"] = await insertLike(a, clipB);
  tries["C likes cB"] = await insertLike(c, clipB);
  await db.query("delete from public.likes where user_id = $1 and clip_id = $2", [c.id, clipB]);
  tries["B follows A"] = await insertFollow(b, a);
  tries["A follows B"] = await insertFollow(a, b);
  tries["C follows B"] = await insertFollow(c, b);
  await db.query("delete from public.follows where follower_id = $1 and following_id = $2", [c.id, b.id]);
  tries["C likes cC as someone else's row"] = await as(db, c, "authenticated", () => attempt(db, () => db.query("insert into public.likes (user_id, clip_id) values ($1, $2)", [a.id, clipC])));
  return { seen, tries, ids: { a, b, c } };
}

test("the six policies give the same answers as before for the blocker, the blocked person, a third person and a visitor", async (t) => {
  // Fresh databases, so the two schemas see exactly the same rows.
  const [now, before] = [await openDb(schema), await openDb(schemaBefore)];
  if (!now || !before) return t.skip("PGlite is not installed");
  // The policies read profiles and profile_settings, which have their own row-level security (own row only), so for a direct
  // table read those subqueries come back empty whatever the block says. Open them in these two throwaway databases so the
  // block conditions are what decides what a role can see.
  for (const db of [now, before]) {
    await db.exec("alter table public.profiles disable row level security; alter table public.profile_settings disable row level security; grant select on public.profiles, public.profile_settings to anon, authenticated;");
  }
  const after = await blockScenario(now);
  const original = await blockScenario(before);
  assert.deepEqual(after.seen, original.seen, "visible rows are identical to the schema before phase 28");
  assert.deepEqual(after.tries, original.tries, "allowed and refused writes are identical to the schema before phase 28");

  // And the rules themselves (so two wrong databases cannot agree): A blocked B.
  assert.deepEqual(after.seen.A.clips, ["cA", "cC"], "the blocker does not see the blocked person's clip");
  assert.deepEqual(after.seen.B.clips, ["cB", "cC"], "the blocked person does not see the blocker's clip");
  assert.deepEqual(after.seen.C.clips, ["cA", "cB", "cC"]);
  assert.deepEqual(after.seen.anon.clips, ["cA", "cB", "cC"], "a signed-out visitor sees every public clip (no requester, so no block applies)");
  assert.deepEqual(after.seen.anon.feed, ["clip of A", "clip of B", "clip of C"], "and sees everything public through the feed function");
  assert.ok(!after.seen.B.likes.includes("A>cC"), "B does not see the like of the person who blocked them");
  assert.ok(after.seen.C.likes.includes("A>cC") && after.seen.C.likes.includes("B>cC"));
  assert.ok(!after.seen.B.comments.includes("A on cC") && after.seen.B.comments.includes("B on cC"));
  assert.ok(!after.seen.A.comments.includes("B on cC") && after.seen.A.comments.includes("A on cC"));
  assert.equal(after.tries["B likes cA (A blocked B)"], "rls");
  assert.equal(after.tries["A likes cB (A blocked B)"], "rls");
  assert.equal(after.tries["C likes cB"], "ok");
  assert.equal(after.tries["B follows A"], "rls");
  assert.equal(after.tries["A follows B"], "rls");
  assert.equal(after.tries["C follows B"], "ok");
  assert.equal(after.tries["C likes cC as someone else's row"], "rls");
  assert.deepEqual(after.seen.B.profile, ["null"], "a blocked person gets no profile for the blocker (a definer function, still working)");
  assert.deepEqual(after.seen.C.profile, ["visible"]);
  assert.deepEqual(after.seen.A.profile, ["visible"], "and the blocker can open their own profile");
});

test("users_are_blocked is closed to clients and no client-run code still needs it", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const { rows: policies } = await db.query("select polname from pg_policy where coalesce(pg_get_expr(polqual, polrelid), '') || coalesce(pg_get_expr(polwithcheck, polrelid), '') like '%users_are_blocked%'");
  assert.deepEqual(policies, [], "no row-level-security policy calls it");
  const { rows: invokers } = await db.query("select proname from pg_proc where pronamespace = 'public'::regnamespace and not prosecdef and prosrc like '%users_are_blocked%' and proname <> 'users_are_blocked'");
  assert.deepEqual(invokers, [], "every function that calls it runs as the owner (security definer)");
  const { rows: views } = await db.query("select viewname from pg_views where schemaname = 'public' and definition like '%users_are_blocked%'");
  assert.deepEqual(views, [], "no view calls it");
  const { rows: columns } = await db.query("select adrelid::regclass::text as t from pg_attrdef where pg_get_expr(adbin, adrelid) like '%users_are_blocked%'");
  assert.deepEqual(columns, [], "no column default or generated column calls it");
  const { rows: callers } = await db.query("select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and prosecdef and prosrc like '%users_are_blocked%'");
  assert.ok(Number(callers[0].n) > 20, "the many security definer callers are still there and unchanged");
});

test("is_blocked_with answers only about the caller, from the verified token, and cannot be told who to be", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const [blocker, blocked, bystander] = [await newUser(db, "Blocker"), await newUser(db, "Blocked"), await newUser(db, "Bystander")];
  await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [blocker.id, blocked.id]);
  const ask = (who: User | null, role: "anon" | "authenticated", other: string | null) =>
    as(db, who, role, async () => (await db.query("select public.is_blocked_with($1) as r", [other])).rows[0].r as boolean);
  assert.equal(await ask(blocker, "authenticated", blocked.id), true, "I blocked them");
  assert.equal(await ask(blocked, "authenticated", blocker.id), true, "they blocked me");
  assert.equal(await ask(bystander, "authenticated", blocked.id), false, "a bystander learns nothing about a block between two others");
  assert.equal(await ask(bystander, "authenticated", blocker.id), false);
  assert.equal(await ask(null, "anon", blocked.id), false, "a signed-out visitor learns nothing");
  assert.equal(await ask(null, "anon", blocker.id), false);
  assert.equal(await ask(blocker, "authenticated", null), false);
  assert.equal(await ask(blocker, "authenticated", bystander.id), false);
  // A forged or unknown token subject is nobody.
  assert.equal(await ask({ id: "", sub: "user_forged", username: "" }, "authenticated", blocked.id), false);
  // A deleted account is nobody, as for every other policy.
  await db.query("update public.profiles set deletion_status = 'deleted' where id = $1", [blocker.id]);
  assert.equal(await ask(blocker, "authenticated", blocked.id), false, "requesting_profile_id() ignores deleted accounts");
  await db.query("update public.profiles set deletion_status = 'active' where id = $1", [blocker.id]);
  // The signature has no way to name an identity.
  const { rows } = await db.query("select pronargs::int as n, proargtypes::text as t, prosecdef from pg_proc where proname = 'is_blocked_with' and pronamespace = 'public'::regnamespace");
  assert.deepEqual(rows.map((r) => [r.n, r.t, r.prosecdef]), [[1, "2950", true]], "one uuid argument (the other person), security definer");
  // The old probe is gone for clients: a signed-in person cannot ask about two other people.
  assert.equal(await as(db, bystander, "authenticated", () => attempt(db, () => db.query("select public.users_are_blocked($1, $2)", [blocker.id, blocked.id]))), "denied");
  assert.equal(await as(db, null, "anon", () => attempt(db, () => db.query("select public.users_are_blocked($1, $2)", [blocker.id, blocked.id]))), "denied");
  const before = await baseline;
  if (before) {
    const open = await as(before, null, "anon", async () => (await before.query("select public.users_are_blocked($1, $2) as r", [blocker.id, blocked.id])).rows);
    assert.ok(open, "(the schema before phase 28 let a signed-out visitor run the same query)");
  }
});

test("profile_relationship reports only a block the caller made, and never that someone blocked them", async (t) => {
  const [now, before] = [await openDb(schema), await openDb(schemaBefore)];
  if (!now || !before) return t.skip("PGlite is not installed");
  const run = async (db: Db) => {
    const [a, b, c] = [await newUser(db, "RelA"), await newUser(db, "RelB"), await newUser(db, "RelC")];
    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [a.id, b.id]);
    await db.query("insert into public.follows (follower_id, following_id) values ($1, $2)", [c.id, a.id]);
    const rel = (who: User | null, target: User) =>
      as(db, who, who ? "authenticated" : "anon", async () => (await db.query("select public.profile_relationship($1) as r", [target.id])).rows[0].r as Record<string, boolean>);
    return {
      blockerView: await rel(a, b),
      blockedView: await rel(b, a),
      bystanderView: await rel(c, a),
      anonView: await rel(null, a),
    };
  };
  const after = await run(now);
  assert.equal(after.blockerView.blocked, true, "the blocker still sees blocked (the Unblock button)");
  assert.equal(after.blockedView.blocked, false, "the blocked person is told nothing");
  assert.equal(after.bystanderView.blocked, false);
  assert.equal(after.bystanderView.followed_by, false);
  assert.equal(after.anonView.blocked, false);
  assert.deepEqual(Object.keys(after.blockerView).sort(), ["blocked", "followed_by", "following", "muted", "restricted"], "same shape as before");
  const original = await run(before);
  assert.equal(original.blockedView.blocked, true, "(before phase 28 the blocked person could read it)");
  assert.deepEqual(after.blockerView, original.blockerView, "everything the blocker sees is unchanged");
  assert.deepEqual(after.bystanderView, original.bystanderView);
});
