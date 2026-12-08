import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { countAfterSave, formatClipTime, normalizeClipSeconds, replyPrefill, startsWithMention, withPostStatus } from "../lib/comment-posting";
import { commentBodySchema } from "../lib/validations/social";
import { mergeServerComments } from "../lib/comment-sync";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("the time badge shows minutes and seconds, and hours only when there are some", () => {
  assert.equal(formatClipTime(0), "0:00");
  assert.equal(formatClipTime(5), "0:05");
  assert.equal(formatClipTime(5.9), "0:05");
  assert.equal(formatClipTime(84), "1:24");
  assert.equal(formatClipTime(3723), "1:02:03");
  assert.equal(formatClipTime(-3), "0:00");
  assert.equal(formatClipTime(Number.NaN), "0:00");
});

test("a timestamp is optional: only a real, non-negative number is one, so old comments and absent values are not timed", () => {
  assert.equal(normalizeClipSeconds(null), null);
  assert.equal(normalizeClipSeconds(undefined), null);
  assert.equal(normalizeClipSeconds("5"), null);
  assert.equal(normalizeClipSeconds(-1), null);
  assert.equal(normalizeClipSeconds(Number.NaN), null);
  assert.equal(normalizeClipSeconds(0), 0, "0:00 is a time, not 'no time'");
  assert.equal(normalizeClipSeconds(12.7), 12);
  assert.equal(normalizeClipSeconds(10 ** 9), 86400);
});

test("Reply fills in the author's @name, and a reply of only that name is not a message", () => {
  assert.equal(replyPrefill("coderralph"), "@coderralph ");
  assert.equal(replyPrefill(""), "");
  assert.equal(startsWithMention("@coderralph nice!", "coderralph"), true);
  assert.equal(startsWithMention("@CoderRalph nice!", "coderralph"), true);
  assert.equal(startsWithMention("@coderralph2 nice!", "coderralph"), false, "a longer name is another person");
  assert.equal(startsWithMention("nice @coderralph", "coderralph"), false);
  assert.equal(startsWithMention(null, "coderralph"), false);
});

test("a comment's status is changed on that comment only, and cleared when it is saved", () => {
  const list = [{ id: "a" }, { id: "temp-1", post_status: "posting" as const }, { id: "b" }];
  const failed = withPostStatus(list, "temp-1", "failed", "Offline");
  assert.deepEqual(failed[1], { id: "temp-1", post_status: "failed", post_error: "Offline" });
  assert.equal(failed[0], list[0]);
  assert.equal(failed[2], list[2]);
  const again = withPostStatus(failed, "temp-1", "posting");
  assert.deepEqual(again[1], { id: "temp-1", post_status: "posting" });
  assert.deepEqual(withPostStatus(again, "temp-1", undefined)[1], { id: "temp-1" });
});

test("the count after a save keeps the comments still being sent from this device", () => {
  assert.equal(countAfterSave(7, 0), 7);
  assert.equal(countAfterSave(7, 2), 9);
  assert.equal(countAfterSave(-1, 0), 0);
});

test("the API accepts an optional whole-second timestamp and refuses nonsense", () => {
  assert.ok(commentBodySchema.safeParse({ content: "hi" }).success, "no timestamp is fine");
  assert.ok(commentBodySchema.safeParse({ content: "hi", clipSeconds: null }).success);
  assert.ok(commentBodySchema.safeParse({ content: "hi", clipSeconds: 0 }).success);
  assert.ok(commentBodySchema.safeParse({ content: "hi", clipSeconds: 125 }).success);
  for (const bad of [-1, 1.5, 86401, "5"]) assert.equal(commentBodySchema.safeParse({ content: "hi", clipSeconds: bad }).success, false, String(bad));
});

test("the route uses the original functions for an ordinary comment and the timed ones only when there is a timestamp", () => {
  const route = read("app/api/clips/[id]/comments/route.ts");
  assert.match(route, /typeof parsed\.data\.clipSeconds === "number" \? parsed\.data\.clipSeconds : null/);
  assert.match(route, /at === null \? "add_comment" : "add_comment_at"/);
  assert.match(route, /at === null \? "add_comment_with_media" : "add_comment_with_media_at"/);
  assert.equal((route.match(/\.\.\.timed/g) ?? []).length, 2, "both the plain and the photo comment carry it");
  // Posting either way still delivers waiting notifications.
  const social = read("lib/social.ts");
  assert.match(social, /"add_comment_at"/);
  assert.match(social, /"add_comment_with_media_at"/);
});

test("a comment still being sent survives a refresh from the server, and a changed time is noticed", () => {
  const row = { parent_id: null, content: "hi", created_at: "2026-12-07T00:00:00Z", deleted: false, is_own: true, likes_count: 0, liked: false, username: "a", display_name: "A" };
  const local = [{ ...row, id: "temp-1", post_status: "posting" as const }];
  const merged = mergeServerComments(local, []);
  assert.deepEqual(merged.comments.map((item) => item.id), ["temp-1"]);
  assert.equal(merged.removed.length, 0);
  const before = [{ ...row, id: "c1", clip_seconds: null as number | null }];
  const after = mergeServerComments(before, [{ ...row, id: "c1", clip_seconds: 5 }]);
  assert.equal(after.comments[0].clip_seconds, 5);
});

test("the comment box is emptied on send, before the request, and keeps what it needs to send again", () => {
  const source = strip(read("components/social/comment-section.tsx"));
  const submit = source.slice(source.indexOf("  function submit("), source.indexOf("  async function send("));
  // Synchronous: no await, so nothing waits for the network. The box is reset, then the request is started.
  assert.doesNotMatch(submit, /\bawait\b|async/);
  assert.match(submit, /setContent\(""\)/);
  assert.match(submit, /setReplyText\(""\)/);
  assert.ok(submit.indexOf('setContent("")') < submit.indexOf("void send(tempId)"), "emptied before sending");
  assert.match(submit, /outgoing\.current\.set\(tempId, \{ parentId, text: trimmed, attached, seconds \}\)/);
  assert.match(submit, /post_status: "posting"/);
  assert.match(submit, /setCount\(\(value\) => value \+ 1\)/);
  // Not blocked by an earlier comment still on its way, and not by a shared "pending" flag.
  assert.doesNotMatch(source, /setPending|\[pending,/);
});

test("a comment that does not go through stays on screen to Retry or Discard, and never sends twice at once", () => {
  const source = strip(read("components/social/comment-section.tsx"));
  const send = source.slice(source.indexOf("  async function send("), source.indexOf("  /** Sends a comment that did not go through again") > 0 ? source.indexOf("  function retryPost(") : undefined);
  assert.match(send, /if \(!entry \|\| sending\.current\.has\(tempId\)\) return;/);
  assert.match(send, /sending\.current\.add\(tempId\)/);
  assert.match(send, /sending\.current\.delete\(tempId\)/);
  assert.match(send, /"failed"/);
  assert.match(send, /Math\.max\(0, value - 1\)/, "a failed comment no longer counts");
  assert.match(source, /function retryPost\(tempId: string\)/);
  assert.match(source, /function discardPost\(tempId: string\)/);
  assert.match(source, /Failed to post/);
  assert.match(source, /\? "Edit" : "Retry"/);
  assert.match(source, />\s*Discard\s*</);
  // Retry puts the comment back to "Posting…" and counts it again.
  assert.match(source, /withPostStatus\(current, tempId, "posting"\)/);
  // The saved comment replaces the temporary one and takes the server's time.
  assert.match(send, /clip_seconds: normalizeClipSeconds\(saved\.clip_seconds \?\? seconds\)/);
  // The photo (already uploaded) is kept for a Retry and only let go when saved or discarded.
  assert.match(source, /function detachAttachment\(key: string\)/);
});

test("the time badge appears only for a timed comment, and seeks the player when pressed", () => {
  const source = strip(read("components/social/comment-section.tsx"));
  assert.match(source, /const stampAt = normalizeClipSeconds\(comment\.clip_seconds\)/);
  assert.match(source, /\{stampAt !== null \? \(/);
  assert.match(source, /player\.current\?\.seek\(stampAt\)/);
  assert.match(source, /bg-accent-soft/);
  // Replies are not timed, and the box offers a timestamp only where there is a player.
  assert.match(source, /const seconds = parentId \? null : stamp/);
  assert.match(source, /timestamp=\{player \? \{ seconds: stamp, onToggle: toggleStamp \} : undefined\}/);
  assert.match(source, /normalizeClipSeconds\(player\?\.current\?\.currentTime\(\)\)/);
  // A photo post has no player, so its comments get no timestamp control.
  const viewer = read("components/clip/clip-viewer.tsx");
  assert.match(viewer, /<PlayerControllerContext\.Provider value=\{photo \? null : controller\}>\{comments\}<\/PlayerControllerContext\.Provider>/);
});

test("Reply fills the box with the author's @name without touching the @mention picker", () => {
  const source = strip(read("components/social/comment-section.tsx"));
  assert.match(source, /setReplyText\(comment\.is_own \? "" : replyPrefill\(comment\.username\)\)/);
  assert.match(source, /blank=\{replyPrefill\(comment\.is_own \? "" : comment\.username\)\}/);
  // The name already in the text is not shown a second time in front of it.
  assert.match(source, /!startsWithMention\(comment\.content, answered\.username\)/);
  const composer = strip(read("components/social/comment-composer.tsx"));
  // The mention picker is still wired exactly as before.
  assert.match(composer, /useMentionPicker\(\{ value, onChange, textareaRef: textarea, disabled: pending, maxLength \}\)/);
  assert.match(composer, /<MentionSuggestions picker=\{picker\}/);
  assert.match(composer, /aria-label="Mention someone"/);
  // The caret is put at the end so typing continues after the name.
  assert.match(composer, /node\.setSelectionRange\(node\.value\.length, node\.value\.length\)/);
});

test("Enter sends on a computer, Shift + Enter and the phone keyboard make a new line, Ctrl or Cmd + Enter always sends", () => {
  const composer = strip(read("components/social/comment-composer.tsx"));
  assert.match(composer, /event\.key !== "Enter" \|\| event\.nativeEvent\.isComposing/);
  assert.match(composer, /!event\.shiftKey && !event\.altKey && window\.matchMedia\("\(pointer: fine\)"\)\.matches/);
  assert.match(composer, /event\.ctrlKey \|\| event\.metaKey \|\| plain/);
});

test("phase 25 is in schema.sql after phase 24, and only adds: a nullable column, no data rewritten", () => {
  const schema = read("supabase/schema.sql");
  const phase = read("supabase/schema-phase25.sql");
  assert.ok(schema.includes(phase.trimEnd()), "schema-phase25.sql is in schema.sql unchanged");
  assert.ok(schema.indexOf("-- Phase 24:") < schema.indexOf("-- Phase 25:") && schema.indexOf("-- Phase 25:") < schema.indexOf("-- Phase 26:"));
  assert.match(phase, /add column if not exists clip_seconds integer/);
  assert.match(phase, /check \(clip_seconds is null or clip_seconds between 0 and 86400\)/);
  assert.doesNotMatch(phase, /update public\.comments|delete from|drop table|drop column|add column[^;]*not null/i);
  // The existing functions are left exactly as they are: no drop, no new overload, so no call can become ambiguous.
  assert.doesNotMatch(phase, /drop function/i);
  assert.doesNotMatch(phase, /function public\.add_comment\(|function public\.add_comment_with_media\(/);
  assert.match(phase, /create or replace function public\.add_comment_at\(target uuid, parent uuid, body text, at_seconds integer\)/);
  assert.match(phase, /grant execute on function public\.add_comment_at\(uuid, uuid, text, integer\) to authenticated;/);
  assert.match(phase, /grant execute on function public\.add_comment_with_media_at\(uuid, uuid, text, uuid, integer\) to authenticated;/);
  assert.match(phase, /grant execute on function public\.list_comments\(uuid\) to anon, authenticated;/);
  assert.doesNotMatch(phase, /on function public\.add_comment\w*\([^)]*\) to anon/);
});

// --- On a real Postgres engine (PGlite) running the actual schema.sql. Skipped when PGlite is missing: npm i --no-save @electric-sql/pglite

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
async function setup(db: Db) {
  counter += 1;
  const username = `timed${counter}`;
  const sub = `user_${username}`;
  const profile = (await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, username, username])).rows[0].id as string;
  const clip = (await db.query("insert into public.clips (user_id, title, description, status, visibility, kind) values ($1, 'Clip', '', 'published', 'public', 'video') returning id", [profile])).rows[0].id as string;
  return { sub, clip };
}
async function as<T>(db: Db, sub: string, run: () => Promise<T>) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub })]);
  await db.exec("set role authenticated");
  try {
    return await run();
  } finally {
    await db.exec("reset role");
  }
}
const call = async <T>(db: Db, sub: string, sql: string, params: unknown[]) => (await as(db, sub, () => db.query(`select public.${sql} as r`, params))).rows[0].r as T;

test("database: a comment keeps its time, an ordinary comment has none, and bad times are refused", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { sub, clip } = await setup(db);
  const timed = await call<{ id: string; clip_seconds: number | null }>(db, sub, "add_comment_at($1::uuid, null, 'nice', 5)", [clip]);
  assert.equal(timed.clip_seconds, 5);
  const plain = await call<{ id: string; clip_seconds: number | null }>(db, sub, "add_comment($1::uuid, null, 'no time')", [clip]);
  assert.equal(plain.clip_seconds ?? null, null, "the ordinary function is untouched: not timed");
  const zero = await call<{ clip_seconds: number | null }>(db, sub, "add_comment_at($1::uuid, null, 'start', 0)", [clip]);
  assert.equal(zero.clip_seconds, 0);

  const listed = await call<Array<{ id: string; clip_seconds: number | null }>>(db, sub, "list_comments($1::uuid)", [clip]);
  const byId = new Map(listed.map((row) => [row.id, row.clip_seconds]));
  assert.equal(byId.get(timed.id), 5);
  assert.equal(byId.get(plain.id), null, "the key is there, and null");
  assert.ok(listed.every((row) => "clip_seconds" in row));

  await assert.rejects(call(db, sub, "add_comment_at($1::uuid, null, 'late', 86401)", [clip]), /invalid comment/);
  await assert.rejects(call(db, sub, "add_comment_at($1::uuid, null, 'early', -1)", [clip]), /invalid comment/);
  const count = Number((await db.query("select comments_count::int as n from public.clips where id = $1", [clip])).rows[0].n);
  assert.equal(count, 3, "refused comments are not counted");
});

test("database: comments that existed before the column have no time, and the functions are not open to anonymous visitors", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { sub, clip } = await setup(db);
  const author = (await db.query("select id from public.profiles where clerk_user_id = $1", [sub])).rows[0].id as string;
  // A row written the old way, without the column, as every comment before this phase was.
  const old = (await db.query("insert into public.comments (user_id, clip_id, content) values ($1, $2, 'old comment') returning id, clip_seconds", [author, clip])).rows[0];
  assert.equal(old.clip_seconds, null);
  const listed = await call<Array<{ id: string; clip_seconds: number | null }>>(db, sub, "list_comments($1::uuid)", [clip]);
  assert.equal(listed.find((row) => row.id === old.id)?.clip_seconds, null);
  const anon = await db.query("select has_function_privilege('anon', 'public.add_comment_at(uuid, uuid, text, integer)', 'execute') as ok");
  assert.equal(anon.rows[0].ok, false);
  const signedIn = await db.query("select has_function_privilege('authenticated', 'public.add_comment_at(uuid, uuid, text, integer)', 'execute') as ok");
  assert.equal(signedIn.rows[0].ok, true);
});

test("database: running phase 25 a second time changes nothing", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  const { sub, clip } = await setup(db);
  await db.exec(read("supabase/schema-phase25.sql"));
  const timed = await call<{ clip_seconds: number | null }>(db, sub, "add_comment_at($1::uuid, null, 'again', 9)", [clip]);
  assert.equal(timed.clip_seconds, 9);
});
