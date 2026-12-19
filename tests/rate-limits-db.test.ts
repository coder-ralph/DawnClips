import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";

/**
 * Phase 29: database-level limits for social actions, the closed list behind consume_rate_limit, notification de-duplication and
 * rate_limits clean-up. Source checks always run; the database checks run on a real Postgres engine (PGlite) over the actual
 * schema.sql and are skipped when @electric-sql/pglite (a devDependency) is not installed.
 * PGlite is one connection, so two transactions cannot overlap here: concurrency is argued from the single-statement claim and
 * the advisory lock (both checked in the source tests), not exercised.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const schema = read("supabase/schema.sql");
const phase = read("supabase/schema-phase29.sql");
const code = phase.replace(/--.*$/gm, "");
const section = (from: string, to: string) => code.slice(code.indexOf(from), code.indexOf(to));

test("phase 29 is the end of schema.sql and creates only the intended objects", () => {
  assert.ok(schema.endsWith(phase), "schema-phase29.sql is appended to schema.sql unchanged");
  assert.ok(schema.indexOf("-- Phase 28:") < schema.indexOf("-- Phase 29:"));
  assert.deepEqual(code.match(/create or replace function public\.\w+/g)?.sort(), [
    "create or replace function public.consume_rate_limit",
    "create or replace function public.enforce_social_rate",
    "create or replace function public.notify_user",
    "create or replace function public.purge_rate_limits",
    "create or replace function public.route_rate_rule",
    "create or replace function public.social_rate_guard",
    "create or replace function public.social_rate_rule",
  ]);
  assert.doesNotMatch(code, /auth\.uid|pg_cron|cron\.schedule|clip_watch_events|drop table|truncate|drop function|create table/i);
  assert.doesNotMatch(code, /create or replace function public\.(set_like|set_follow|add_comment|edit_clip|report_content)/, "the write functions themselves are untouched");
});

test("the only deletes are bounded expired rate_limits rows: one pass up front and the purge helper", () => {
  const deletes = code.match(/delete from [\w.]+/g) ?? [];
  assert.deepEqual(deletes, ["delete from public.rate_limits", "delete from public.rate_limits"]);
  const first = code.indexOf("delete from public.rate_limits");
  const pass = code.slice(first, code.indexOf("create index if not exists rate_limits_window_idx"));
  assert.match(pass, /interval '2 days'/);
  assert.match(pass, /order by old\.window_start\s+limit 5000\s+for update skip locked/, "the one-time pass is bounded");
  assert.ok(first < code.indexOf("drop trigger"), "it runs before any trigger DDL holds a table lock");
  const purge = section("function public.purge_rate_limits", "function public.enforce_social_rate");
  assert.match(purge, /random\(\) >= 0\.01/);
  assert.match(purge, /interval '2 days'/);
  assert.match(purge, /limit 200\s+for update skip locked/);
});

test("limits are claimed with the single-statement helper, raise PT429 and are keyed by the verified profile", () => {
  const enforce = section("function public.enforce_social_rate", "function public.social_rate_guard");
  assert.match(enforce, /claim_rate_slot\('u:' \|\| actor::text \|\| ':' \|\| action \|\| ':' \|\| tier::text, rule\[1\], rule\[2\]\)/);
  assert.match(enforce, /raise exception 'rate limited' using errcode = 'PT429'/);
  const guard = section("function public.social_rate_guard", "drop trigger if exists likes_rate_limit");
  assert.match(guard, /if public\.requesting_clerk_id\(\) is null then/, "no token, no limit");
  assert.match(guard, /actor = public\.requesting_profile_id\(\)/, "only the verified person's own rows count");
  assert.match(guard, /if tg_op = 'DELETE' and pg_trigger_depth\(\) > 1 then\s+return old;/, "deletes made by another trigger are not counted");
  assert.doesNotMatch(guard, /auth\.jwt|current_setting/, "identity comes from the shared helpers");
  const consume = section("function public.consume_rate_limit", "function public.notify_user");
  assert.match(consume, /rule := public\.route_rate_rule\(action\)/);
  assert.match(consume, /claim_rate_slot\(actor \|\| ':' \|\| action, rule\[1\], rule\[2\]\)/);
  assert.doesNotMatch(consume.replace("function public.consume_rate_limit(action text, max_hits integer, window_seconds integer)", ""), /max_hits|window_seconds/, "the caller's numbers are never read");
});

test("notify_user keeps every earlier check, then de-duplicates likes, follows and comment likes and caps a person", () => {
  const notify = section("function public.notify_user", "revoke all on function public.route_rate_rule");
  const from = schema.lastIndexOf("create or replace function public.notify_user", schema.indexOf("-- Phase 29:"));
  const earlier = schema.slice(from, schema.indexOf("\n$$;", from));
  // Every statement of the previous definition still runs, in order, before the new ones.
  for (const line of earlier.split("\n").map((l) => l.trim()).filter((l) => /^(if |select \* into|insert into)/.test(l) && !l.startsWith("insert"))) {
    assert.ok(notify.includes(line), `still checks: ${line}`);
  }
  assert.ok(notify.indexOf("notify_likes") < notify.indexOf("pg_advisory_xact_lock"), "preferences are checked first");
  assert.ok(notify.indexOf("pg_advisory_xact_lock") < notify.indexOf("insert into public.notifications"));
  assert.match(notify, /kind in \('like', 'follow', 'comment_like'\)/, "comments, replies and mentions are not merged");
  assert.match(notify, /interval '24 hours'/);
  assert.match(notify, /claim_rate_slot\('n:pair:' \|\| actor::text \|\| ':' \|\| recipient::text, 60, 3600\)/);
  assert.match(notify, /claim_rate_slot\('n:actor:' \|\| actor::text, 300, 3600\)/);
  assert.ok(notify.indexOf("'n:actor:'") < notify.indexOf("'n:pair:'"), "the per-person counter is always claimed first, so parallel requests cannot deadlock on per-recipient rows");
});

test("grants: helpers and trigger functions are owner-only (not even the service role), consume_rate_limit stays for signed-in people", () => {
  for (const signature of ["route_rate_rule(text)", "social_rate_rule(text, integer)", "purge_rate_limits()", "enforce_social_rate(uuid, text)", "social_rate_guard()", "notify_user(uuid, uuid, text, uuid)", "claim_rate_slot(text, integer, integer)", "purge_visitor_slots()"]) {
    assert.ok(code.includes(`revoke all on function public.${signature} from public, anon, authenticated, service_role;`), `revoke ${signature}`);
  }
  assert.ok(code.includes("revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;"));
  assert.deepEqual(code.match(/grant execute on function [^;]+;/g), ["grant execute on function public.consume_rate_limit(text, integer, integer) to authenticated;"]);
});

test("every action the app passes to consume_rate_limit is in the list, with the same numbers", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
    }
  };
  walk("app");
  walk("lib");
  const calls: Array<{ file: string; action: string; max: number; window: number }> = [];
  for (const file of files) {
    const text = read(file);
    for (const match of text.matchAll(/rpc\(\s*"consume_rate_limit",\s*\{([^}]*)\}/g)) {
      const body = match[1];
      const action = /action:\s*"([^"]+)"/.exec(body)?.[1];
      const max = /max_hits:\s*(\d+)/.exec(body)?.[1];
      const window = /window_seconds:\s*(\d+)/.exec(body)?.[1];
      assert.ok(action && max && window, `${file}: literal action, max_hits and window_seconds`);
      calls.push({ file, action, max: Number(max), window: Number(window) });
    }
  }
  assert.ok(calls.length >= 15, "the routes' calls were found");
  for (const call of calls) {
    const rule = (await db.query("select public.route_rate_rule($1) as r", [call.action])).rows[0].r as number[] | null;
    assert.deepEqual(rule, [call.max, call.window], `${call.file}: ${call.action} must be in route_rate_rule with ${call.max} per ${call.window} s`);
  }
  const used = new Set(calls.map((c) => c.action)).size;
  assert.equal(
    (section("function public.route_rate_rule", "function public.social_rate_rule").match(/when '/g) ?? []).length,
    used,
    "no action is listed that no route uses",
  );
});

test("the app maps 'rate limited' to 429 and the block route reports it", () => {
  const social = read("lib/social.ts");
  assert.match(social, /message\.includes\("rate limited"\)\) return \{ status: 429,/);
  assert.ok(social.indexOf('"rate limited"') < social.indexOf('"unauthorized"'), "checked before the generic cases");
  const block = read("app/api/profiles/[id]/block/route.ts");
  assert.match(block, /PT429/);
  assert.match(block, /status: 429/);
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
after(async () => {
  for (const promise of opened) await (await promise)?.close();
});

let counter = 0;
type User = { id: string; sub: string };
async function newUser(db: Db, name: string): Promise<User> {
  counter += 1;
  const username = `${name}${counter}`.toLowerCase();
  const sub = `user_${username}`;
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, name, username]);
  return { id: rows[0].id as string, sub };
}
async function newClip(db: Db, owner: User, title: string) {
  const { rows } = await db.query("insert into public.clips (user_id, title, status, visibility) values ($1, $2, 'published', 'public') returning id", [owner.id, title]);
  return rows[0].id as string;
}
async function newComment(db: Db, clip: string, author: User, content: string) {
  const { rows } = await db.query("insert into public.comments (clip_id, user_id, content) values ($1, $2, $3) returning id", [clip, author.id, content]);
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
const asUser = <T>(db: Db, who: User, run: () => Promise<T>) => as(db, who, "authenticated", run);
/** Runs the statement as the person; returns "ok" or the database error { message, code }. */
async function outcome(db: Db, who: User, sql: string, params: unknown[] = []): Promise<"ok" | { message: string; code?: string }> {
  try {
    await asUser(db, who, () => db.query(sql, params));
    return "ok";
  } catch (error) {
    const e = error as { message?: string; code?: string };
    return { message: e.message ?? String(error), code: e.code };
  }
}
const limited = (result: Awaited<ReturnType<typeof outcome>>) => result !== "ok" && result.message === "rate limited" && result.code === "PT429";
/** The session keeps the last person's token after a query; this is a session with none (the owner, a database test). */
const noToken = (db: Db) => db.query("select set_config('request.jwt.claims', '', false)");
/** purge_rate_limits runs on about 1% of calls: find a random seed whose next draw fires it, so a test is not a coin flip. */
async function forceNextPurge(db: Db) {
  for (let k = 1; k < 5000; k += 1) {
    await db.query("select setseed($1)", [k / 5001]);
    const draw = Number((await db.query("select random() as r")).rows[0].r);
    if (draw < 0.01) {
      await db.query("select setseed($1)", [k / 5001]);
      return;
    }
  }
  throw new Error("no seed found");
}
const bucket = async (db: Db, key: string) => (await db.query("select window_start, hit_count from public.rate_limits where bucket = $1", [key])).rows[0];
const seed = (db: Db, key: string, hits: number, agoSeconds = 1) =>
  db.query(
    "insert into public.rate_limits (bucket, window_start, hit_count) values ($1, now() - ($3 || ' seconds')::interval, $2) on conflict (bucket) do update set window_start = excluded.window_start, hit_count = excluded.hit_count",
    [key, hits, agoSeconds],
  );
const count = async (db: Db, sql: string, params: unknown[] = []) => Number((await db.query(sql, params)).rows[0].n);
const notifications = (db: Db, recipient: User, kind: string) =>
  count(db, "select count(*)::int as n from public.notifications where recipient_id = $1 and type = $2", [recipient.id, kind]);

test("consume_rate_limit uses the listed numbers, ignores the caller's, and refuses unknown actions without writing", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Consumer");
  const call = (action: string, max: number, window: number) =>
    asUser(db, me, async () => (await db.query("select public.consume_rate_limit($1, $2, $3) as r", [action, max, window])).rows[0].r as boolean);
  // 'report' is 10 per hour. Asking for 1000 per 1 second changes nothing.
  const results: boolean[] = [];
  for (let i = 0; i < 12; i += 1) results.push(await call("report", 1000, 1));
  assert.deepEqual(results, [...Array(10).fill(true), false, false]);
  assert.equal((await bucket(db, `${me.sub}:report`)).hit_count, 10, "a full window stays at its cap");
  // Asking for a tiny cap does not tighten it either.
  assert.equal(await call("comment", 1, 3600), true);
  assert.equal(await call("comment", 1, 3600), true);
  // Unknown actions, the trigger actions and arbitrary names write nothing.
  const before = await count(db, "select count(*)::int as n from public.rate_limits");
  for (const action of ["made_up", "db_like", "x".repeat(40), "", "REPORT", "report "]) assert.equal(await call(action, 5, 60), false, `refused: "${action}"`);
  assert.equal(await count(db, "select count(*)::int as n from public.rate_limits"), before, "no row was created");
  // Without a token it is false, and nothing is written for the empty identity.
  const anonymous = await as(db, null, "authenticated", async () => (await db.query("select public.consume_rate_limit('report', 10, 60) as r")).rows[0].r);
  assert.equal(anonymous, false);
  // A new window starts after the listed span.
  await db.query("update public.rate_limits set window_start = now() - interval '3601 seconds' where bucket = $1", [`${me.sub}:report`]);
  assert.equal(await call("report", 1, 1), true);
  assert.equal((await bucket(db, `${me.sub}:report`)).hit_count, 1);
});

test("rules: every window is at most one day, every trigger action has two tiers, and the internal functions are owner-only", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const actions = [...new Set(code.match(/'(db_[a-z_]+)'/g)?.map((a) => a.slice(1, -1)))];
  assert.deepEqual(actions.sort(), ["db_block", "db_bookmark", "db_clip_edit", "db_comment", "db_comment_edit", "db_comment_like", "db_follow", "db_like", "db_profile_control", "db_report"]);
  for (const action of actions) {
    for (const tier of [1, 2]) {
      const rule = (await db.query("select public.social_rate_rule($1, $2) as r", [action, tier])).rows[0].r as number[];
      assert.ok(rule && rule[0] >= 1 && rule[1] >= 1 && rule[1] <= 86400, `${action} tier ${tier}`);
    }
    const [burst, sustained] = await Promise.all([1, 2].map(async (tier) => (await db.query("select public.social_rate_rule($1, $2) as r", [action, tier])).rows[0].r as number[]));
    assert.ok(sustained[1] > burst[1] && sustained[0] >= burst[0], `${action}: the longer tier is longer and at least as large`);
    assert.equal((await db.query("select public.social_rate_rule($1, 3) as r", [action])).rows[0].r, null);
  }
  for (const action of ["like", "comment", "report", "made_up"]) assert.equal((await db.query("select public.social_rate_rule($1, 1) as r", [action])).rows[0].r, null);
  const routes = (await db.query("select a, public.route_rate_rule(a) as r from unnest(array['clip_view','clip_watch','like','comment_like','comment','comment_image','report','profile_update','clip_upload','post_upload','link_preview','link_preview_image','mention_search','push_subscribe','delete_account']) a")).rows;
  for (const row of routes) assert.ok((row.r as number[])[1] <= 86400, `${row.a}`);

  // Supabase grants execute on new functions to its roles by default; the phase must take it back from the service role too.
  await db.exec("grant execute on all functions in schema public to service_role");
  await db.exec(phase);
  const privileges = await db.query(`
    select p.proname,
      has_function_privilege('anon', p.oid, 'execute') as anon,
      has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
      has_function_privilege('service_role', p.oid, 'execute') as service_role
    from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname in ('route_rate_rule','social_rate_rule','purge_rate_limits','enforce_social_rate','social_rate_guard','notify_user','claim_rate_slot','consume_rate_limit')
    order by p.proname`);
  const byName = Object.fromEntries(privileges.rows.map((r) => [r.proname as string, r]));
  for (const name of ["route_rate_rule", "social_rate_rule", "purge_rate_limits", "enforce_social_rate", "social_rate_guard", "notify_user", "claim_rate_slot"]) {
    assert.deepEqual([byName[name].anon, byName[name].authenticated, byName[name].service_role], [false, false, false], `${name} is owner-only`);
  }
  assert.deepEqual([byName.consume_rate_limit.anon, byName.consume_rate_limit.authenticated], [false, true]);
  // One signature per function name.
  const names = (await db.query("select proname, count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace group by proname having count(*) > 1")).rows;
  assert.deepEqual(names, []);
  // Direct calls are refused.
  const bad = await outcome(db, await newUser(db, "Caller"), "select public.enforce_social_rate(gen_random_uuid(), 'db_like')");
  assert.ok(bad !== "ok" && /permission denied/.test(bad.message));
});

test("each guarded table stops at its burst cap with 'rate limited' (PT429), and one action under the cap still works", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Active");
  const other = await newUser(db, "Other");
  const theirClip = await newClip(db, other, "their clip");
  const myClip = await newClip(db, me, "my clip");
  const theirComment = await newComment(db, theirClip, other, "hello");
  const myComment = await newComment(db, myClip, me, "mine");
  const third = await newUser(db, "Third");
  await db.exec("grant insert, delete on public.blocks to authenticated");

  const cases: Array<{ action: string; first: [string, unknown[]]; again: [string, unknown[]] }> = [
    { action: "db_like", first: ["select public.set_like($1, true)", [theirClip]], again: ["select public.set_like($1, false)", [theirClip]] },
    { action: "db_comment_like", first: ["select public.set_comment_like($1, true)", [theirComment]], again: ["select public.set_comment_like($1, false)", [theirComment]] },
    { action: "db_follow", first: ["select public.set_follow($1, true)", [other.id]], again: ["select public.set_follow($1, false)", [other.id]] },
    { action: "db_bookmark", first: ["select public.set_bookmark($1, true)", [theirClip]], again: ["select public.set_bookmark($1, false)", [theirClip]] },
    { action: "db_profile_control", first: ["select public.set_profile_control($1, 'mute', true)", [other.id]], again: ["select public.set_profile_control($1, 'mute', false)", [other.id]] },
    { action: "db_block", first: ["insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [me.id, third.id]], again: ["delete from public.blocks where blocker_id = $1 and blocked_id = $2", [me.id, third.id]] },
    { action: "db_report", first: ["select public.report_content('clip', $1, 'spam', '')", [theirClip]], again: ["select public.report_content('comment', $1, 'spam', '')", [theirComment]] },
    { action: "db_comment", first: ["select public.add_comment($1, null, 'a new comment')", [theirClip]], again: ["select public.add_comment($1, null, 'another comment')", [theirClip]] },
    { action: "db_comment_edit", first: ["select public.edit_comment($1, 'edited once')", [myComment]], again: ["select public.edit_comment($1, 'edited twice')", [myComment]] },
    { action: "db_clip_edit", first: ["select public.edit_clip($1, 'new title one', '', '{}')", [myClip]], again: ["select public.edit_clip($1, 'new title two', '', '{}')", [myClip]] },
  ];
  for (const c of cases) {
    const key = `u:${me.id}:${c.action}:1`;
    const rule = (await db.query("select public.social_rate_rule($1, 1) as r", [c.action])).rows[0].r as number[];
    // One place left: the next action is the last allowed one.
    await seed(db, key, rule[0] - 1);
    assert.equal(await outcome(db, me, c.first[0], c.first[1]), "ok", `${c.action}: allowed with one place left`);
    assert.equal((await bucket(db, key)).hit_count, rule[0], `${c.action}: that action used the last place`);
    const refused = await outcome(db, me, c.again[0], c.again[1]);
    assert.ok(limited(refused), `${c.action}: refused with 'rate limited' / PT429, got ${JSON.stringify(refused)}`);
    assert.equal((await bucket(db, key)).hit_count, rule[0], `${c.action}: a refused action does not grow the counter`);
    // Nothing was written by the refused action, and the window ending frees it again.
    await db.query("update public.rate_limits set window_start = now() - ($2 || ' seconds')::interval where bucket = $1", [key, rule[1] + 5]);
    assert.equal(await outcome(db, me, c.again[0], c.again[1]), "ok", `${c.action}: allowed again in a new window`);
  }
});

test("the longer tier also stops a person, and a refusal leaves the burst counter untouched", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Steady");
  const other = await newUser(db, "Target");
  const clip = await newClip(db, other, "clip for the long tier");
  await seed(db, `u:${me.id}:db_like:2`, 1500, 10);
  const refused = await outcome(db, me, "select public.set_like($1, true)", [clip]);
  assert.ok(limited(refused));
  assert.equal(await bucket(db, `u:${me.id}:db_like:1`), undefined, "the burst counter was rolled back with the action");
  assert.equal(await count(db, "select count(*)::int as n from public.likes where user_id = $1", [me.id]), 0);
  assert.equal((await db.query("select likes_count from public.clips where id = $1", [clip])).rows[0].likes_count, 0);
});

test("a like and an unlike both count, a duplicate like counts too, and other people are not affected", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Toggler");
  const you = await newUser(db, "Bystander");
  const owner = await newUser(db, "Owner");
  const clip = await newClip(db, owner, "toggled");
  for (const liked of [true, false, true, true]) await outcome(db, me, "select public.set_like($1, $2)", [clip, liked]);
  // like (1), unlike (1), like (1), duplicate like (1, the row trigger runs before the conflict is resolved).
  assert.equal((await bucket(db, `u:${me.id}:db_like:1`)).hit_count, 4);
  await seed(db, `u:${me.id}:db_like:1`, 120);
  assert.ok(limited(await outcome(db, me, "select public.set_like($1, false)", [clip])));
  assert.equal(await outcome(db, you, "select public.set_like($1, true)", [clip]), "ok", "someone else's counter is their own");
});

test("only the signed-in person's own rows count: no token and other people's actions are never limited", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Limited");
  const owner = await newUser(db, "Creator");
  const clip = await newClip(db, owner, "creator clip");
  await seed(db, `u:${me.id}:db_like:1`, 120);
  await seed(db, `u:${me.id}:db_follow:1`, 40);
  // The owner of the database (tests, the SQL editor) has no token, and neither does a service-role job: nothing is counted.
  await noToken(db);
  await db.query("insert into public.likes (user_id, clip_id) values ($1, $2)", [me.id, clip]);
  await db.query("delete from public.likes where user_id = $1", [me.id]);
  assert.equal((await bucket(db, `u:${me.id}:db_like:1`)).hit_count, 120, "nothing was counted");
  // A token for a different person does not count rows of this one (a definer function acting on someone else's row).
  await noToken(db);
  await db.query("insert into public.follows (follower_id, following_id) values ($1, $2)", [me.id, owner.id]);
  const removed = await outcome(db, owner, "select public.remove_follower($1)", [me.id]);
  assert.equal(removed, "ok", "removing a follower is not the follower's action");
  assert.equal((await bucket(db, `u:${me.id}:db_follow:1`)).hit_count, 40);
  assert.equal(await bucket(db, `u:${owner.id}:db_follow:1`), undefined, "and it is not the remover's follow either");
  await noToken(db);
});

test("blocking someone still works when the blocker's follow and mute caps are full: cascade deletes are not counted", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Safety");
  const them = await newUser(db, "Annoying");
  await db.exec("grant insert, delete on public.blocks to authenticated");
  await noToken(db);
  await db.query("insert into public.follows (follower_id, following_id) values ($1, $2)", [me.id, them.id]);
  await db.query("insert into public.profile_controls (owner_id, target_id, kind) values ($1, $2, 'mute')", [me.id, them.id]);
  await seed(db, `u:${me.id}:db_follow:1`, 40);
  await seed(db, `u:${me.id}:db_profile_control:1`, 20);
  // At their caps, a deliberate follow change is refused, but the block (which removes both rows) goes through.
  assert.ok(limited(await outcome(db, me, "select public.set_follow($1, false)", [them.id])));
  assert.equal(await outcome(db, me, "insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [me.id, them.id]), "ok");
  assert.equal(await count(db, "select count(*)::int as n from public.follows where follower_id = $1 and following_id = $2", [me.id, them.id]), 0, "the follow was removed by the block");
  assert.equal(await count(db, "select count(*)::int as n from public.profile_controls where owner_id = $1 and target_id = $2", [me.id, them.id]), 0);
  assert.equal((await bucket(db, `u:${me.id}:db_follow:1`)).hit_count, 40, "and neither cascade delete was counted");
  assert.equal((await bucket(db, `u:${me.id}:db_profile_control:1`)).hit_count, 20);
  assert.equal((await bucket(db, `u:${me.id}:db_block:1`)).hit_count, 1, "the block itself was");
});

test("direct table writes are limited the same way as the functions", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Direct");
  const victim = await newUser(db, "Victim");
  await db.exec("grant insert, delete on public.blocks to authenticated");
  await seed(db, `u:${me.id}:db_block:1`, 29);
  assert.equal(await outcome(db, me, "insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [me.id, victim.id]), "ok");
  assert.ok(limited(await outcome(db, me, "delete from public.blocks where blocker_id = $1 and blocked_id = $2", [me.id, victim.id])));
  assert.equal(await count(db, "select count(*)::int as n from public.blocks where blocker_id = $1", [me.id]), 1, "the refused delete changed nothing");
  // A direct update of the title counts as a clip edit; an update of other columns does not.
  const clip = await newClip(db, me, "direct edit");
  await seed(db, `u:${me.id}:db_clip_edit:1`, 60);
  assert.ok(limited(await outcome(db, me, "update public.clips set title = 'changed' where id = $1", [clip])));
  assert.equal(await outcome(db, me, "update public.clips set views_count = views_count where id = $1", [clip]), "ok", "not an edit of the post");
  assert.equal((await db.query("select title from public.clips where id = $1", [clip])).rows[0].title, "direct edit");
});

test("like, unlike, like tells the owner once; comments and replies are never merged", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const fan = await newUser(db, "Fan");
  const owner = await newUser(db, "Streamer");
  const clip = await newClip(db, owner, "notified");
  for (const liked of [true, false, true, false, true]) assert.equal(await outcome(db, fan, "select public.set_like($1, $2)", [clip, liked]), "ok");
  assert.equal(await notifications(db, owner, "like"), 1, "one notification for the whole toggle");
  assert.equal((await db.query("select likes_count from public.clips where id = $1", [clip])).rows[0].likes_count, 1, "the like itself still works");
  // A day later the same person liking again is news again.
  await db.query("update public.notifications set created_at = now() - interval '25 hours' where recipient_id = $1", [owner.id]);
  await outcome(db, fan, "select public.set_like($1, false)", [clip]);
  await outcome(db, fan, "select public.set_like($1, true)", [clip]);
  assert.equal(await notifications(db, owner, "like"), 2);
  // A different person, or a different clip, is a different notification.
  const second = await newUser(db, "SecondFan");
  await outcome(db, second, "select public.set_like($1, true)", [clip]);
  assert.equal(await notifications(db, owner, "like"), 3);
  // Follows: follow, unfollow, follow.
  for (const follow of [true, false, true]) await outcome(db, fan, "select public.set_follow($1, $2)", [owner.id, follow]);
  assert.equal(await notifications(db, owner, "follow"), 1);
  // Comments are never merged.
  for (const body of ["first", "second", "third"]) assert.equal(await outcome(db, fan, "select public.add_comment($1, null, $2)", [clip, body]), "ok");
  assert.equal(await notifications(db, owner, "comment"), 3);
});

test("a person's notifications are capped per recipient and in all; the action itself still works", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const noisy = await newUser(db, "Noisy");
  const recipient = await newUser(db, "Recipient");
  const elsewhere = await newUser(db, "Elsewhere");
  const clip = await newClip(db, recipient, "pair cap");
  const otherClip = await newClip(db, elsewhere, "actor cap");
  await seed(db, `n:pair:${noisy.id}:${recipient.id}`, 60);
  assert.equal(await outcome(db, noisy, "select public.add_comment($1, null, 'over the pair cap')", [clip]), "ok");
  assert.equal(await count(db, "select count(*)::int as n from public.comments where clip_id = $1 and user_id = $2", [clip, noisy.id]), 1, "the comment was posted");
  assert.equal(await notifications(db, recipient, "comment"), 0, "but no notification");
  // Another recipient is not affected by the pair cap.
  assert.equal(await outcome(db, noisy, "select public.add_comment($1, null, 'to someone else')", [otherClip]), "ok");
  assert.equal(await notifications(db, elsewhere, "comment"), 1);
  // The overall cap.
  await seed(db, `n:actor:${noisy.id}`, 300);
  await outcome(db, noisy, "select public.add_comment($1, null, 'over the actor cap')", [otherClip]);
  assert.equal(await notifications(db, elsewhere, "comment"), 1);
  // A new window restores it.
  await db.query("update public.rate_limits set window_start = now() - interval '3601 seconds' where bucket in ($1, $2)", [`n:pair:${noisy.id}:${recipient.id}`, `n:actor:${noisy.id}`]);
  await outcome(db, noisy, "select public.add_comment($1, null, 'after the window')", [clip]);
  assert.equal(await notifications(db, recipient, "comment"), 1);
  // Notifications turned off, blocked, restricted: still no notification, and they do not use up a place.
  const quiet = await newUser(db, "Quiet");
  const quietClip = await newClip(db, quiet, "quiet clip");
  await db.query("update public.profile_settings set notify_comments = false where profile_id = $1", [quiet.id]);
  await outcome(db, noisy, "select public.add_comment($1, null, 'to someone who turned it off')", [quietClip]);
  assert.equal(await notifications(db, quiet, "comment"), 0);
  assert.equal(await bucket(db, `n:pair:${noisy.id}:${quiet.id}`), undefined, "a skipped notification does not take a place");
});

test("a person cannot spend someone else's places: the counters belong to the actor", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const a = await newUser(db, "ActorA");
  const b = await newUser(db, "ActorB");
  const owner = await newUser(db, "Owner");
  const clip = await newClip(db, owner, "shared target");
  await seed(db, `n:pair:${a.id}:${owner.id}`, 60);
  await outcome(db, a, "select public.set_like($1, true)", [clip]);
  await outcome(db, b, "select public.set_like($1, true)", [clip]);
  assert.equal(await count(db, "select count(*)::int as n from public.notifications where recipient_id = $1 and actor_id = $2", [owner.id, a.id]), 0);
  assert.equal(await count(db, "select count(*)::int as n from public.notifications where recipient_id = $1 and actor_id = $2", [owner.id, b.id]), 1);
});

test("clean-up: only rows expired for two days go, at most 200 per call, and nothing else is touched", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  await db.query("delete from public.rate_limits");
  await db.query("insert into public.rate_limits (bucket, window_start, hit_count) select 'old:' || g, now() - interval '3 days', 1 from generate_series(1, 450) g");
  await seed(db, "fresh:window", 3, 10);
  await seed(db, "day-old:window", 3, 86400 + 3600);
  await seed(db, "almost:two:days", 3, 2 * 86400 - 600);
  const old = () => count(db, "select count(*)::int as n from public.rate_limits where bucket like 'old:%'");
  // The call is random (about 1%), so call it until it fires.
  let before = await old();
  let firedAt = 0;
  for (let i = 0; i < 3000 && before === 450; i += 1) {
    await db.query("select public.purge_rate_limits()");
    before = await old();
    firedAt = i;
  }
  assert.ok(firedAt < 3000 && before < 450, "the purge ran");
  assert.ok(450 - before <= 200 && 450 - before >= 1, `bounded batch (${450 - before} removed)`);
  for (const keep of ["fresh:window", "day-old:window", "almost:two:days"]) assert.ok(await bucket(db, keep), `${keep} is kept`);
  // Which rows go first: the oldest.
  await db.query("update public.rate_limits set window_start = now() - interval '10 days' where bucket = 'old:450' ");
  let guard = 0;
  while ((await old()) > 0 && guard < 20000) {
    await db.query("select public.purge_rate_limits()");
    guard += 1;
  }
  assert.equal(await old(), 0, "the backlog drains");
  for (const keep of ["fresh:window", "day-old:window", "almost:two:days"]) assert.ok(await bucket(db, keep), `${keep} still kept`);
});

test("consume_rate_limit and the guards call the purge, which never touches a live window", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const me = await newUser(db, "Purger");
  const owner = await newUser(db, "PurgeOwner");
  const clip = await newClip(db, owner, "purge clip");
  const stale = () => count(db, "select count(*)::int as n from public.rate_limits where bucket like 'stale:%'");
  const plant = () =>
    db.query("insert into public.rate_limits (bucket, window_start, hit_count) select 'stale:' || g, now() - interval '5 days', 1 from generate_series(1, 30) g on conflict (bucket) do nothing");
  await db.query("delete from public.rate_limits");
  await plant();
  assert.equal(await stale(), 30);
  // Through consume_rate_limit.
  await forceNextPurge(db);
  await asUser(db, me, () => db.query("select public.consume_rate_limit('link_preview', 60, 300)"));
  assert.equal(await stale(), 0, "purged by consume_rate_limit");
  assert.equal((await bucket(db, `${me.sub}:link_preview`)).hit_count, 1, "and the call itself was counted");
  // Through a guarded action (enforce_social_rate).
  await plant();
  await forceNextPurge(db);
  assert.equal(await outcome(db, me, "select public.set_like($1, true)", [clip]), "ok");
  assert.equal(await stale(), 0, "purged by a guarded action");
  assert.equal((await bucket(db, `u:${me.id}:db_like:1`)).hit_count, 1);
  assert.ok(await bucket(db, `${me.sub}:link_preview`), "live windows are untouched");
});

test("running the phase again changes nothing, and its one clean-up pass removes only old rows", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const objects = async () =>
    JSON.stringify([
      (await db.query("select tgrelid::regclass::text as t, tgname, tgenabled from pg_trigger where not tgisinternal and tgname like '%rate_limit%' order by 1, 2")).rows,
      (await db.query("select proname, pronargs, prosecdef, proconfig from pg_proc where pronamespace = 'public'::regnamespace and proname in ('consume_rate_limit','notify_user','social_rate_guard','enforce_social_rate','route_rate_rule','social_rate_rule','purge_rate_limits') order by 1")).rows,
      (await db.query("select indexname from pg_indexes where schemaname = 'public' and indexname in ('rate_limits_window_idx','notifications_dedupe_idx') order by 1")).rows,
      (await db.query("select proname, has_function_privilege('authenticated', oid, 'execute') as a, has_function_privilege('anon', oid, 'execute') as n from pg_proc where pronamespace = 'public'::regnamespace and proname in ('consume_rate_limit','notify_user','social_rate_guard') order by 1")).rows,
    ]);
  const before = await objects();
  assert.match(before, /likes_rate_limit/);
  assert.match(before, /comments_rate_limit_edit/);
  assert.match(before, /clips_rate_limit/);
  await db.query("delete from public.rate_limits");
  await seed(db, "recent:window", 5, 60);
  await seed(db, "stale:window", 5, 3 * 86400);
  await db.exec(phase);
  assert.equal(await objects(), before);
  assert.ok(await bucket(db, "recent:window"));
  assert.equal(await bucket(db, "stale:window"), undefined);
  // The one-time pass is bounded: a bigger backlog is cut by 5000 rows, oldest first, and the rest waits for the purge helper.
  await db.query("insert into public.rate_limits (bucket, window_start, hit_count) select 'backlog:' || g, now() - interval '4 days' - (g || ' seconds')::interval, 1 from generate_series(1, 5600) g");
  await db.exec(phase);
  assert.equal(await count(db, "select count(*)::int as n from public.rate_limits where bucket like 'backlog:%'"), 600);
  assert.equal(await count(db, "select max(substring(bucket from 9)::int)::int as n from public.rate_limits where bucket like 'backlog:%'"), 600, "the oldest went first: backlog:1 to backlog:600 are the newest");
  assert.ok(await bucket(db, "recent:window"));
  await db.exec(phase);
  assert.equal(await objects(), before);
  const triggers = (await db.query("select count(*)::int as n from pg_trigger where not tgisinternal and tgname like '%rate_limit%'")).rows[0].n;
  assert.equal(triggers, 10);
});

test("what already worked still works: the first like notifies, a comment notifies, a reply notifies, preferences are honored", async (t) => {
  const db = await current;
  if (!db) return t.skip("PGlite is not installed");
  const owner = await newUser(db, "Regular");
  const guest = await newUser(db, "Guest");
  const clip = await newClip(db, owner, "regular clip");
  assert.equal(await outcome(db, guest, "select public.set_like($1, true)", [clip]), "ok");
  assert.equal(await notifications(db, owner, "like"), 1);
  assert.equal(await outcome(db, guest, "select public.add_comment($1, null, 'nice')", [clip]), "ok");
  assert.equal(await notifications(db, owner, "comment"), 1);
  const commentId = (await db.query("select id from public.comments where clip_id = $1 and user_id = $2", [clip, guest.id])).rows[0].id as string;
  assert.equal(await outcome(db, owner, "select public.add_comment($1, $2, 'thanks')", [clip, commentId]), "ok");
  assert.equal(await notifications(db, guest, "reply"), 1);
  await db.query("update public.profile_settings set notify_likes = false where profile_id = $1", [owner.id]);
  const other = await newUser(db, "Another");
  await outcome(db, other, "select public.set_like($1, true)", [clip]);
  assert.equal(await notifications(db, owner, "like"), 1, "likes are off for the owner");
});
