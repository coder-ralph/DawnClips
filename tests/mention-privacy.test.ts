import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Phase 27: "Allow @mentions from" (Everyone / Profiles you follow / No one). Source checks always run; the database
 * checks run on a real Postgres engine (PGlite) over the actual schema.sql and are skipped when it is missing:
 *   npm i --no-save @electric-sql/pglite
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("phase 27 is in schema.sql unchanged, adds one defaulted column and replaces only the mention functions", () => {
  const schema = read("supabase/schema.sql");
  const phase = read("supabase/schema-phase27.sql");
  // Appended unchanged; anything after it is a later phase (28 and on), so this stays true as phases are added.
  const at = schema.indexOf(phase);
  assert.ok(at >= 0, "schema-phase27.sql is appended to schema.sql unchanged");
  assert.ok(schema.length === at + phase.length || /^-- Phase (2[89]|[3-9]\d):/.test(schema.slice(at + phase.length)), "only later phases follow it");
  assert.ok(schema.indexOf("-- Phase 26:") < schema.indexOf("-- Phase 27:"));
  const code = phase.replace(/--.*$/gm, "");
  assert.match(code, /add column if not exists mention_policy text not null default 'everyone'/);
  assert.match(code, /check \(mention_policy in \('everyone', 'following', 'none'\)\)/);
  assert.deepEqual(code.match(/create or replace function public\.\w+/g)?.sort(), [
    "create or replace function public.denied_mentions",
    "create or replace function public.mention_allowed",
    "create or replace function public.mention_suggestions",
    "create or replace function public.record_mentions",
  ]);
  assert.doesNotMatch(code, /drop |delete from public\.(?!notifications)|update public\.|add_comment|edit_comment|edit_clip/i);
  assert.match(code, /revoke all on function public\.mention_allowed\(uuid, uuid\) from public, anon, authenticated/);
  assert.doesNotMatch(code, /grant execute on function public\.mention_allowed/);
  assert.match(code, /grant execute on function public\.denied_mentions\(text\) to authenticated/);
});

type Db = {
  exec: (sql: string) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  close: () => Promise<void>;
};
let dbPromise: Promise<Db | null> | null = null;
function openDb(): Promise<Db | null> {
  dbPromise ??= (async () => {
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
      await db.exec(read("supabase/schema.sql").replace(/create extension if not exists pgcrypto;/g, ""));
      return db;
    } catch (error) {
      if (error instanceof Error && /Cannot find|ERR_MODULE_NOT_FOUND/.test(error.message)) return null;
      throw error;
    }
  })();
  return dbPromise;
}
after(async () => {
  await (await dbPromise)?.close();
});

let counter = 0;
type User = { id: string; sub: string; username: string };
async function newUser(db: Db, name: string, policy: "everyone" | "following" | "none" = "everyone"): Promise<User> {
  counter += 1;
  const username = `${name}${counter}`.toLowerCase();
  const sub = `user_${username}`;
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, name, username]);
  const id = rows[0].id as string;
  if (policy !== "everyone") await db.query("update public.profile_settings set mention_policy = $2 where profile_id = $1", [id, policy]);
  return { id, sub, username };
}
const setPolicy = (db: Db, who: User, policy: string) => db.query("update public.profile_settings set mention_policy = $2 where profile_id = $1", [who.id, policy]);
const follow = (db: Db, follower: User, target: User) => db.query("insert into public.follows (follower_id, following_id) values ($1, $2)", [follower.id, target.id]);

async function rpc<T = Record<string, unknown>>(db: Db, who: User | null, call: string, params: unknown[] = []): Promise<T> {
  await db.query("select set_config('request.jwt.claims', $1, false)", [who ? JSON.stringify({ sub: who.sub }) : "{}"]);
  await db.exec(`set role ${who ? "authenticated" : "service_role"}`);
  try {
    return (await db.query(`select public.${call} as r`, params)).rows[0].r as T;
  } finally {
    await db.exec("reset role");
  }
}
async function newClip(db: Db, owner: User, description = "") {
  return (await db.query("insert into public.clips (user_id, title, description, status, visibility, kind, published_at) values ($1, 'Clip', $2, 'published', 'public', 'video', now()) returning id", [owner.id, description])).rows[0].id as string;
}
const post = (db: Db, who: User, clip: string, text: string, parent: string | null = null) =>
  rpc<{ id: string }>(db, who, "add_comment($1::uuid, $2::uuid, $3)", [clip, parent, text]);
const inbox = async (db: Db, to: User) =>
  (await db.query("select type from public.notifications where recipient_id = $1 order by created_at, type", [to.id])).rows.map((row) => row.type as string);
const commentCount = async (db: Db, clip: string) => Number((await db.query("select count(*)::int as n from public.comments where clip_id = $1", [clip])).rows[0].n);
const noDb = (t: test.TestContext) => t.skip("install @electric-sql/pglite to run the database tests");

test("database: everyone is the default, and only the three values are accepted", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const user = await newUser(db, "Fresh");
  assert.equal((await db.query("select mention_policy from public.profile_settings where profile_id = $1", [user.id])).rows[0].mention_policy, "everyone");
  await assert.rejects(setPolicy(db, user, "friends"), /profile_settings_mention_policy_check/);
  for (const value of ["following", "none", "everyone"]) await setPolicy(db, user, value);
});

test("database: a person can change only their own setting, and cannot call the rule or read other people's", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [me, other] = [await newUser(db, "Me"), await newUser(db, "Other")];
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: me.sub })]);
  await db.exec("set role authenticated");
  try {
    const own = await db.query("update public.profile_settings set mention_policy = 'none' where profile_id = $1 returning profile_id", [me.id]);
    assert.equal(own.rows.length, 1);
    const theirs = await db.query("update public.profile_settings set mention_policy = 'none' where profile_id = $1 returning profile_id", [other.id]);
    assert.equal(theirs.rows.length, 0, "row security: someone else's row is not touched");
    assert.equal((await db.query("select * from public.profile_settings where profile_id = $1", [other.id])).rows.length, 0, "and not readable");
    await assert.rejects(db.query("select public.mention_allowed($1::uuid, $2::uuid)", [me.id, other.id]), /permission denied/);
  } finally {
    await db.exec("reset role");
  }
});

test("database: 'No one' refuses a comment that names the person; nothing is saved, counted or sent", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [owner, writer, target] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Quiet", "none")];
  const clip = await newClip(db, owner);
  await assert.rejects(post(db, writer, clip, `hey @${target.username}`), new RegExp(`mention not allowed: @${target.username}`));
  assert.equal(await commentCount(db, clip), 0);
  assert.equal(Number((await db.query("select comments_count::int as n from public.clips where id = $1", [clip])).rows[0].n), 0);
  assert.deepEqual(await inbox(db, target), []);
  assert.deepEqual(await inbox(db, owner), [], "the post owner was not told about a comment that was never saved");
});

test("database: the same rule holds for replies, timed comments and edits", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [owner, writer, target] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Quiet", "none")];
  const clip = await newClip(db, owner);
  const top = await post(db, writer, clip, "first");
  await assert.rejects(post(db, writer, clip, `@${target.username} reply`, top.id), /mention not allowed/);
  await assert.rejects(rpc(db, writer, "add_comment_at($1::uuid, null, $2, 7)", [clip, `@${target.username} at 0:07`]), /mention not allowed/);
  const plain = await post(db, writer, clip, "fine");
  await assert.rejects(rpc(db, writer, "edit_comment($1::uuid, $2)", [plain.id, `now @${target.username}`]), /mention not allowed/);
  assert.equal((await db.query("select content from public.comments where id = $1", [plain.id])).rows[0].content, "fine", "the edit was not applied");
  assert.equal(await commentCount(db, clip), 2);
});

test("database: 'Profiles you follow' lets in only the people this person follows", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [owner, friend, stranger, target] = [await newUser(db, "Host"), await newUser(db, "Friend"), await newUser(db, "Stranger"), await newUser(db, "Picky", "following")];
  const clip = await newClip(db, owner);
  await follow(db, target, friend); // target follows friend, so friend may mention target
  await post(db, friend, clip, `@${target.username} hello`);
  assert.deepEqual(await inbox(db, target), ["mention_comment"]);
  await follow(db, stranger, target); // being followed BY target is what counts, not following target
  await assert.rejects(post(db, stranger, clip, `@${target.username} hi`), /mention not allowed/);
  await setPolicy(db, target, "everyone");
  await post(db, stranger, clip, `@${target.username} hi`);
  await setPolicy(db, target, "none");
  await assert.rejects(post(db, friend, clip, `@${target.username} hi again`), /mention not allowed/);
});

test("database: one refused name refuses the whole text and lists only the refused names; others are unaffected", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [owner, writer, open, quiet, shy] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Open"), await newUser(db, "Quiet", "none"), await newUser(db, "Shy", "none")];
  const clip = await newClip(db, owner);
  await assert.rejects(post(db, writer, clip, `@${open.username} @${quiet.username} @${shy.username}`), (error: Error) => {
    assert.match(error.message, new RegExp(`mention not allowed: @${quiet.username}, @${shy.username}`));
    assert.doesNotMatch(error.message, new RegExp(open.username));
    return true;
  });
  assert.deepEqual(await inbox(db, open), []);
  await post(db, writer, clip, `@${open.username} just you`);
  assert.deepEqual(await inbox(db, open), ["mention_comment"], "existing behaviour for people who allow it");
});

test("database: a name already recorded stays allowed when its owner later turns mentions off; a new name does not", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [owner, writer, target, newcomer] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Early"), await newUser(db, "Late", "none")];
  const clip = await newClip(db, owner);
  const written = await post(db, writer, clip, `@${target.username} first`);
  await setPolicy(db, target, "none");
  await rpc(db, writer, "edit_comment($1::uuid, $2)", [written.id, `@${target.username} first, edited`]);
  assert.equal((await db.query("select content from public.comments where id = $1", [written.id])).rows[0].content, `@${target.username} first, edited`);
  assert.deepEqual(await inbox(db, target), ["mention_comment"], "not told again");
  await assert.rejects(rpc(db, writer, "edit_comment($1::uuid, $2)", [written.id, `@${target.username} and @${newcomer.username}`]), new RegExp(`@${newcomer.username}`));
});

test("database: your own name, a blocked person and a name that is not a person never produce a refusal", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [owner, writer, blocker] = [await newUser(db, "Host"), await newUser(db, "Writer", "none"), await newUser(db, "Blocker", "none")];
  const clip = await newClip(db, owner);
  await post(db, writer, clip, `note to self @${writer.username} and @nobodyhere123`);
  await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [blocker.id, writer.id]);
  const saved = await post(db, writer, clip, `@${blocker.username} hi`);
  assert.ok(saved.id, "saved without a message, so the setting does not reveal the block");
  assert.deepEqual(await inbox(db, blocker), []);
});

test("database: denied_mentions tells the upload step who cannot be named; it is for signed-in people only", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [writer, open, quiet] = [await newUser(db, "Writer"), await newUser(db, "Open"), await newUser(db, "Quiet", "none")];
  const denied = await rpc<string[]>(db, writer, "denied_mentions($1)", [`@${open.username} @${quiet.username} @${writer.username}`]);
  assert.deepEqual(denied, [quiet.username]);
  assert.deepEqual(await rpc<string[]>(db, writer, "denied_mentions($1)", ["no names"]), []);
  await db.exec("set role anon");
  try {
    await assert.rejects(db.query("select public.denied_mentions('@x')"), /permission denied/);
  } finally {
    await db.exec("reset role");
  }
});

test("database: edited descriptions are refused, and the publish step skips such people without a row or a notification", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [owner, quiet, open] = [await newUser(db, "Host"), await newUser(db, "Quiet", "none"), await newUser(db, "Open")];
  const clip = await newClip(db, owner);
  await assert.rejects(rpc(db, owner, "edit_clip($1::uuid, 'Title', $2, '{}'::text[])", [clip, `with @${quiet.username}`]), /mention not allowed/);
  assert.equal((await db.query("select description from public.clips where id = $1", [clip])).rows[0].description, "");
  await rpc(db, owner, "edit_clip($1::uuid, 'Title', $2, '{}'::text[])", [clip, `with @${open.username}`]);
  assert.deepEqual(await inbox(db, open), ["mention_post"]);

  // The publish step runs as the service role, after the description was saved: a person who turned mentions off in
  // between is simply not told.
  const late = await newClip(db, owner, `hi @${quiet.username} @${open.username}`);
  const added = Number(await rpc(db, null, "record_mentions('clip', $1::uuid)", [late]));
  assert.equal(added, 1);
  assert.deepEqual(await inbox(db, quiet), []);
  assert.equal(Number((await db.query("select count(*)::int as n from public.content_mentions where mentioned_id = $1", [quiet.id])).rows[0].n), 0);
});

test("database: the picker is told who does not allow it (can_mention), in both the search and the following list", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const [me, open, quiet, picky] = [await newUser(db, "Me"), await newUser(db, "Zopen"), await newUser(db, "Zquiet", "none"), await newUser(db, "Zpicky", "following")];
  for (const person of [open, quiet, picky]) await follow(db, me, person);
  const search = await rpc<{ people: Array<{ username: string; can_mention: boolean }> }>(db, me, "mention_suggestions('z', 8)");
  const by = new Map(search.people.map((person) => [person.username, person.can_mention]));
  assert.equal(by.get(open.username), true);
  assert.equal(by.get(quiet.username), false);
  assert.equal(by.get(picky.username), false, "I follow them, but they do not follow me");
  await follow(db, picky, me);
  const following = await rpc<{ scope: string; people: Array<{ username: string; can_mention: boolean }> }>(db, me, "mention_suggestions('', 8)");
  assert.equal(following.scope, "following");
  const list = new Map(following.people.map((person) => [person.username, person.can_mention]));
  assert.equal(list.get(picky.username), true, "now they follow me");
  assert.equal(list.get(quiet.username), false);
  assert.ok(following.people.every((person) => typeof person.can_mention === "boolean"));
});

test("database: running phase 27 a second time changes nothing", async (t) => {
  const db = await openDb();
  if (!db) return noDb(t);
  const quiet = await newUser(db, "Quiet", "none");
  await db.exec(read("supabase/schema-phase27.sql"));
  assert.equal((await db.query("select mention_policy from public.profile_settings where profile_id = $1", [quiet.id])).rows[0].mention_policy, "none", "an existing choice is kept");
  const [owner, writer] = [await newUser(db, "Host"), await newUser(db, "Writer")];
  const clip = await newClip(db, owner);
  await assert.rejects(post(db, writer, clip, `@${quiet.username}`), /mention not allowed/);
});
