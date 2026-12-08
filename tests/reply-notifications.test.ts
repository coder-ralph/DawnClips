import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Phase 26: a person gets ONE notification for a reply. Someone named in it (the @name the Reply button fills in, or
 * anyone else) gets "mentioned you in a comment" and not also "replied to your comment" / "commented on your post".
 * Source checks always run; the database checks run on a real Postgres engine (PGlite) over the actual schema.sql and
 * are skipped when it is missing:  npm i --no-save @electric-sql/pglite
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("phase 26 is in schema.sql after phase 25, replaces only record_mentions and changes no table", () => {
  const schema = read("supabase/schema.sql");
  const phase = read("supabase/schema-phase26.sql");
  assert.ok(schema.includes(phase.trimEnd()), "schema-phase26.sql is in schema.sql unchanged");
  assert.ok(schema.indexOf("-- Phase 25:") < schema.indexOf("-- Phase 26:") && schema.indexOf("-- Phase 26:") < schema.indexOf("-- Phase 27:"));
  const code = phase.replace(/--.*$/gm, "");
  assert.deepEqual(code.match(/create or replace function public\.\w+/g), ["create or replace function public.record_mentions"]);
  assert.doesNotMatch(code, /alter table|create table|drop |update public\.|add_comment/i);
  assert.match(code, /grant execute on function public\.record_mentions\(text, uuid\) to service_role/);
  assert.doesNotMatch(code, /grant [^;]*\bto\b[^;]*\b(anon|authenticated|public)\b/, "still server-only");
});

test("README tells the owner to run phase 26 as well", () => {
  assert.match(read("README.md"), /schema-phase26\.sql/);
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
async function newUser(db: Db, name: string): Promise<User> {
  counter += 1;
  const username = `${name}${counter}`.toLowerCase();
  const sub = `user_${username}`;
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, name, username]);
  return { id: rows[0].id as string, sub, username };
}
async function rpc<T = Record<string, unknown>>(db: Db, who: User, call: string, params: unknown[] = []): Promise<T> {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: who.sub })]);
  await db.exec("set role authenticated");
  try {
    return (await db.query(`select public.${call} as r`, params)).rows[0].r as T;
  } finally {
    await db.exec("reset role");
  }
}
async function newClip(db: Db, owner: User) {
  return (await db.query("insert into public.clips (user_id, title, description, status, visibility, kind) values ($1, 'Clip', '', 'published', 'public', 'video') returning id", [owner.id])).rows[0].id as string;
}
const post = (db: Db, who: User, clip: string, text: string, parent: string | null = null) =>
  rpc<{ id: string }>(db, who, "add_comment($1::uuid, $2::uuid, $3)", [clip, parent, text]);
/** Every notification this person has, as "type" strings, oldest first. */
const inbox = async (db: Db, to: User) =>
  (await db.query("select type from public.notifications where recipient_id = $1 order by created_at, type", [to.id])).rows.map((row) => row.type as string);

async function scene(db: Db) {
  const [owner, author, writer, ana] = [await newUser(db, "Host"), await newUser(db, "Author"), await newUser(db, "Writer"), await newUser(db, "Ana")];
  const clip = await newClip(db, owner);
  const top = await post(db, author, clip, "the comment being answered"); // the post owner is told "comment" for this one
  return { owner, author, writer, ana, clip, top };
}

test("database: keeping the prefilled @name sends the author only the mention, never the reply too", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, clip, top } = await scene(db);
  await post(db, writer, clip, `@${author.username} thanks!`, top.id);
  assert.deepEqual(await inbox(db, author), ["mention_comment"]);
});

test("database: deleting the prefilled @name (nobody else named) sends the normal reply notification", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, clip, top } = await scene(db);
  await post(db, writer, clip, "thanks!", top.id);
  assert.deepEqual(await inbox(db, author), ["reply"]);
});

test("database: naming someone else mentions them, and the author of the comment still gets the reply", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, ana, clip, top } = await scene(db);
  await post(db, writer, clip, `@${ana.username} look at this`, top.id);
  assert.deepEqual(await inbox(db, ana), ["mention_comment"]);
  assert.deepEqual(await inbox(db, author), ["reply"]);
});

test("database: naming both the author and someone else: each gets one mention and nobody gets the reply", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, ana, clip, top } = await scene(db);
  await post(db, writer, clip, `@${author.username} @${ana.username} both of you`, top.id);
  assert.deepEqual(await inbox(db, author), ["mention_comment"]);
  assert.deepEqual(await inbox(db, ana), ["mention_comment"]);
});

test("database: the post owner, named in a reply, gets the mention and not also 'commented on your post'", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { owner, author, writer, clip, top } = await scene(db);
  const before = await inbox(db, owner);
  assert.deepEqual(before, ["comment"], "told about the first comment, as always");
  await post(db, writer, clip, `@${owner.username} @${author.username}`, top.id);
  assert.deepEqual(await inbox(db, owner), ["comment", "mention_comment"], "the reply adds the mention only");
  assert.deepEqual(await inbox(db, author), ["mention_comment"]);

  const second = await post(db, writer, clip, "plain reply to the author", top.id);
  assert.ok(second.id);
  assert.deepEqual(await inbox(db, owner), ["comment", "mention_comment", "comment"], "not named: the post owner is told about the comment as before");
});

test("database: a top-level comment naming the post owner sends the mention only", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const [owner, writer] = [await newUser(db, "Host"), await newUser(db, "Writer")];
  const clip = await newClip(db, owner);
  await post(db, writer, clip, `@${owner.username} nice clip`);
  assert.deepEqual(await inbox(db, owner), ["mention_comment"]);
  await post(db, writer, clip, "another comment");
  assert.deepEqual(await inbox(db, owner), ["mention_comment", "comment"], "not named: told about the comment as before");
});

test("database: a timed reply (add_comment_at) follows the same rule", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, clip, top } = await scene(db);
  await rpc(db, writer, "add_comment_at($1::uuid, $2::uuid, $3, 12)", [clip, top.id, `@${author.username} see 0:12`]);
  assert.deepEqual(await inbox(db, author), ["mention_comment"]);
});

test("database: other people's earlier notifications, and the author's earlier replies, are never removed", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, ana, clip, top } = await scene(db);
  await post(db, ana, clip, "first reply from someone else", top.id); // author: reply from ana
  await post(db, writer, clip, "first reply from the writer", top.id); // author: reply from the writer
  await post(db, writer, clip, `@${author.username} and again`, top.id); // author: mention from the writer
  const rows = (await db.query("select type, actor_id from public.notifications where recipient_id = $1 order by created_at, type", [author.id])).rows;
  assert.deepEqual(rows.map((row) => row.type), ["reply", "reply", "mention_comment"]);
  assert.equal(rows.filter((row) => row.actor_id === ana.id).length, 1);
});

test("database: a name added by editing is not announced to someone already told about that comment, but is to a new person", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, ana, clip, top } = await scene(db);
  const reply = await post(db, writer, clip, "thanks!", top.id);
  assert.deepEqual(await inbox(db, author), ["reply"]);
  await rpc(db, writer, "edit_comment($1::uuid, $2)", [reply.id, `@${author.username} @${ana.username} thanks!`]);
  assert.deepEqual(await inbox(db, author), ["reply"], "already told about this reply: no second notification");
  assert.deepEqual(await inbox(db, ana), ["mention_comment"], "a new name is announced");
  await rpc(db, writer, "edit_comment($1::uuid, $2)", [reply.id, `@${author.username} thanks again`]);
  assert.deepEqual(await inbox(db, author), ["reply"]);
});

test("database: a person who turned notifications off gets neither, and nobody else is affected", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { author, writer, ana, clip, top } = await scene(db);
  await db.query("insert into public.profile_settings (profile_id, in_app_notifications) values ($1, false) on conflict (profile_id) do update set in_app_notifications = false", [author.id]);
  await post(db, writer, clip, `@${author.username} @${ana.username}`, top.id);
  assert.deepEqual(await inbox(db, author), []);
  assert.deepEqual(await inbox(db, ana), ["mention_comment"]);
});

test("database: running phase 26 a second time changes nothing", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  await db.exec(read("supabase/schema-phase26.sql"));
  const { author, writer, clip, top } = await scene(db);
  await post(db, writer, clip, `@${author.username} hi`, top.id);
  assert.deepEqual(await inbox(db, author), ["mention_comment"]);
});
