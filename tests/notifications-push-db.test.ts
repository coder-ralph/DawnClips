import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Phase 18 on a real Postgres engine (PGlite) running the actual supabase/schema.sql: "liked your comment"
 * notifications, the unread count and list that go with them, and the push claim that hands each notification to the
 * browser-notification sender once. People are signed in with role `authenticated` plus a Clerk-style JWT subject.
 * Skipped when PGlite is missing:  npm i --no-save @electric-sql/pglite
 */

type Db = {
  exec: (sql: string) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  close: () => Promise<void>;
};

const schemaUrl = new URL("../supabase/schema.sql", import.meta.url);
const phase18Url = new URL("../supabase/schema-phase18.sql", import.meta.url);
const phase19Url = new URL("../supabase/schema-phase19.sql", import.meta.url);
const phase20Url = new URL("../supabase/schema-phase20.sql", import.meta.url);
const phase21Url = new URL("../supabase/schema-phase21.sql", import.meta.url);
const phase22Url = new URL("../supabase/schema-phase22.sql", import.meta.url);
const phase23Url = new URL("../supabase/schema-phase23.sql", import.meta.url);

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
      await db.exec(readFileSync(schemaUrl, "utf8").replace(/create extension if not exists pgcrypto;/g, ""));
      return db;
    } catch (error) {
      if (error instanceof Error && /Cannot find|ERR_MODULE_NOT_FOUND/.test(error.message)) return null;
      throw error;
    }
  })();
  return dbPromise;
}

after(async () => {
  const db = await dbPromise;
  await db?.close();
});

async function withDb(t: test.TestContext, run: (db: Db) => Promise<void>) {
  const db = await openDb();
  if (!db) {
    t.skip("install @electric-sql/pglite to run the database tests");
    return;
  }
  await run(db);
}

let counter = 0;
type User = { id: string; sub: string };

async function newUser(db: Db, name: string): Promise<User> {
  counter += 1;
  const username = `${name}${counter}`.toLowerCase();
  const sub = `user_${username}`;
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, name, username]);
  return { id: rows[0].id as string, sub };
}

async function asUser<T>(db: Db, sub: string | null, fn: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claims', $1, false)", [sub ? JSON.stringify({ sub }) : "{}"]);
  await db.exec(`set role ${sub ? "authenticated" : "anon"}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}

async function rpc<T = Record<string, unknown>>(db: Db, who: User | null, call: string, params: unknown[] = []): Promise<T> {
  const { rows } = await asUser(db, who?.sub ?? null, () => db.query(`select public.${call} as r`, params));
  return rows[0].r as T;
}

async function newClip(db: Db, owner: User, kind: "video" | "photo" = "video") {
  const { rows } = await db.query("insert into public.clips (user_id, title, status, visibility, kind) values ($1, 'Clip', 'published', 'public', $2) returning id", [owner.id, kind]);
  const id = rows[0].id as string;
  if (kind === "photo") {
    await db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, 0, 'image/webp', 1000, 10, 10)", [id]);
  }
  return id;
}

const comment = (db: Db, who: User, clip: string, text = "hello", parent: string | null = null) =>
  rpc<{ id: string }>(db, who, "add_comment($1::uuid, $2::uuid, $3)", [clip, parent, text]);
const likeComment = (db: Db, who: User, id: string, should = true) => rpc(db, who, "set_comment_like($1::uuid, $2::boolean)", [id, should]);
const count = async (db: Db, to: User, type: string) =>
  Number((await db.query("select count(*)::int as n from public.notifications where recipient_id = $1 and type = $2", [to.id, type])).rows[0].n);

test("phase 18 is part of schema.sql, followed by phases 19 to 22 (the last one at the end)", () => {
  const schema = readFileSync(schemaUrl, "utf8");
  const phase = readFileSync(phase18Url, "utf8");
  const next = readFileSync(phase19Url, "utf8");
  assert.ok(schema.includes(phase.trimEnd()), "schema.sql must contain schema-phase18.sql as written");
  const twenty = readFileSync(phase20Url, "utf8");
  const twentyOne = readFileSync(phase21Url, "utf8");
  const twentyTwo = readFileSync(phase22Url, "utf8");
  const last = readFileSync(phase23Url, "utf8");
  assert.ok(schema.includes(next.trimEnd()), "schema.sql must contain schema-phase19.sql as written");
  assert.ok(schema.includes(twenty.trimEnd()), "schema.sql must contain schema-phase20.sql as written");
  assert.ok(schema.includes(twentyOne.trimEnd()), "schema.sql must contain schema-phase21.sql as written");
  assert.ok(schema.includes(twentyTwo.trimEnd()), "schema.sql must contain schema-phase22.sql as written");
  assert.ok(schema.trimEnd().endsWith(last.trimEnd()), "schema.sql must end with schema-phase23.sql");
  assert.ok(schema.lastIndexOf(phase.trimEnd()) < schema.lastIndexOf(next.trimEnd()), "phase 19 comes after phase 18");
  assert.ok(schema.lastIndexOf(next.trimEnd()) < schema.lastIndexOf(twenty.trimEnd()), "phase 20 comes after phase 19");
  assert.ok(schema.lastIndexOf(twenty.trimEnd()) < schema.lastIndexOf(twentyOne.trimEnd()), "phase 21 comes after phase 20");
  assert.ok(schema.lastIndexOf(twentyOne.trimEnd()) < schema.lastIndexOf(last.trimEnd()), "phase 22 comes after phase 21");
});

test("liking a comment notifies its author once, with the clip to open", async (t) => {
  await withDb(t, async (db) => {
    const [author, fan, owner] = [await newUser(db, "Author"), await newUser(db, "Fan"), await newUser(db, "Owner")];
    const clip = await newClip(db, owner, "photo");
    const written = await comment(db, author, clip);
    await likeComment(db, fan, written.id);
    assert.equal(await count(db, author, "comment_like"), 1);

    // Unlike then like again: the like counts, but the author is not told twice.
    await likeComment(db, fan, written.id, false);
    await likeComment(db, fan, written.id, true);
    await likeComment(db, fan, written.id, true);
    assert.equal(await count(db, author, "comment_like"), 1);

    const list = await rpc<Array<{ type: string; reference_id: string; comment_id: string; clip_kind: string; is_read: boolean }>>(db, author, "list_notifications(30)");
    const liked = list.find((item) => item.type === "comment_like");
    assert.ok(liked, "the like is listed");
    assert.equal(liked.reference_id, clip, "reference_id is the clip, so the link opens the post");
    assert.equal(liked.comment_id, written.id);
    assert.equal(liked.clip_kind, "photo");
    assert.equal(await rpc(db, author, "unread_notification_count()"), 1);
  });
});

test("a comment like follows the usual rules: not your own, not when blocked, and the likes switch is respected", async (t) => {
  await withDb(t, async (db) => {
    const [author, fan, blocked, owner] = [await newUser(db, "Writer"), await newUser(db, "Liker"), await newUser(db, "Blocked"), await newUser(db, "Host")];
    const clip = await newClip(db, owner);
    const written = await comment(db, author, clip);

    await likeComment(db, author, written.id);
    assert.equal(await count(db, author, "comment_like"), 0, "liking your own comment tells nobody");

    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [author.id, blocked.id]);
    await assert.rejects(likeComment(db, blocked, written.id));
    assert.equal(await count(db, author, "comment_like"), 0);

    await db.query("update public.profile_settings set notify_likes = false where profile_id = $1", [author.id]);
    await likeComment(db, fan, written.id);
    assert.equal(await count(db, author, "comment_like"), 0, "the Likes switch turns these off");
    await db.query("update public.profile_settings set notify_likes = true where profile_id = $1", [author.id]);
  });
});

test("a like on a comment that was deleted is neither listed nor counted", async (t) => {
  await withDb(t, async (db) => {
    const [author, fan, owner] = [await newUser(db, "Gone"), await newUser(db, "Early"), await newUser(db, "Place")];
    const clip = await newClip(db, owner);
    const written = await comment(db, author, clip);
    await likeComment(db, fan, written.id);
    assert.equal(await rpc(db, author, "unread_notification_count()"), 1);
    await rpc(db, author, "delete_comment($1::uuid)", [written.id]);
    assert.equal(await rpc(db, author, "unread_notification_count()"), 0);
    const list = await rpc<Array<{ type: string }>>(db, author, "list_notifications(30)");
    assert.ok(!list.some((item) => item.type === "comment_like"));
  });
});

test("the unread count and the list agree after reading one and after reading all", async (t) => {
  await withDb(t, async (db) => {
    const [author, fan, owner] = [await newUser(db, "Reader"), await newUser(db, "Sender"), await newUser(db, "Place")];
    const clip = await newClip(db, owner);
    const first = await comment(db, author, clip, "one");
    const second = await comment(db, author, clip, "two");
    await likeComment(db, fan, first.id);
    await likeComment(db, fan, second.id);
    assert.equal(await rpc(db, author, "unread_notification_count()"), 2);
    const list = await rpc<Array<{ id: string; is_read: boolean }>>(db, author, "list_notifications(30)");
    await rpc(db, author, "mark_notification_read($1::uuid)", [list[0].id]);
    // Reading the same one again changes nothing.
    await rpc(db, author, "mark_notification_read($1::uuid)", [list[0].id]);
    assert.equal(await rpc(db, author, "unread_notification_count()"), 1);
    await rpc(db, author, "mark_all_notifications_read()");
    assert.equal(await rpc(db, author, "unread_notification_count()"), 0);
  });
});

test("browser notifications: push_subscriptions cannot be read or written from the browser", async (t) => {
  await withDb(t, async (db) => {
    const person = await newUser(db, "Private");
    await db.query("insert into public.push_subscriptions (profile_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)", [
      person.id,
      "https://push.example/send/abcdefghijklmnop",
      "p".repeat(40),
      "a".repeat(16),
    ]);
    await assert.rejects(asUser(db, person.sub, () => db.query("select * from public.push_subscriptions")), /permission denied/);
    await assert.rejects(
      asUser(db, person.sub, () => db.query("insert into public.push_subscriptions (profile_id, endpoint, p256dh, auth) values ($1, 'https://push.example/send/zzzzzzzzzzzzzzzz', $2, $3)", [person.id, "p".repeat(40), "a".repeat(16)])),
      /permission denied/,
    );
    await assert.rejects(rpc(db, person, "claim_push_notifications(5)"), /permission denied/);
  });
});

test("web_push_enabled is only changed by the server; saving other preferences keeps it", async (t) => {
  await withDb(t, async (db) => {
    const person = await newUser(db, "Switch");
    await db.query("update public.profile_settings set web_push_enabled = true where profile_id = $1", [person.id]);
    await asUser(db, person.sub, () => db.query("update public.profile_settings set autoplay = false where profile_id = $1", [person.id]));
    assert.equal((await db.query("select web_push_enabled from public.profile_settings where profile_id = $1", [person.id])).rows[0].web_push_enabled, true, "an ordinary save does not turn it off");
    await asUser(db, person.sub, () => db.query("update public.profile_settings set web_push_enabled = false where profile_id = $1", [person.id]));
    assert.equal((await db.query("select web_push_enabled from public.profile_settings where profile_id = $1", [person.id])).rows[0].web_push_enabled, true, "the browser cannot change it");
    await asUser(db, person.sub, () => db.query("update public.profile_settings set web_push_enabled = true where profile_id = $1", [person.id]));
    await db.query("update public.profile_settings set web_push_enabled = false where profile_id = $1", [person.id]);
    await asUser(db, person.sub, () => db.query("update public.profile_settings set web_push_enabled = true where profile_id = $1", [person.id]));
    assert.equal((await db.query("select web_push_enabled from public.profile_settings where profile_id = $1", [person.id])).rows[0].web_push_enabled, false, "the browser cannot turn it on either");
  });
});

type Claimed = Array<{ id: string; type: string; recipient_id: string; actor_name: string; clip_id: string | null; clip_kind: string | null; subscriptions: Array<{ endpoint: string }> }>;

test("claim_push_notifications hands each notification out once, only to people who turned it on", async (t) => {
  await withDb(t, async (db) => {
    const [target, actor, quiet, owner] = [await newUser(db, "Target"), await newUser(db, "Actor"), await newUser(db, "Quiet"), await newUser(db, "Place")];
    const clip = await newClip(db, owner, "photo");
    const written = await comment(db, target, clip);
    const quietComment = await comment(db, quiet, clip);
    // Drain anything left by earlier tests, then start clean.
    await db.query("update public.notifications set push_claimed_at = now()");

    // `target` turned browser notifications on and has a browser; `quiet` has a browser but the setting is off.
    await db.query("update public.profile_settings set web_push_enabled = true where profile_id = $1", [target.id]);
    for (const [person, endpoint] of [[target, "https://push.example/send/target-endpoint-0001"], [quiet, "https://push.example/send/quiet-endpoint-0002"]] as const) {
      await db.query("insert into public.push_subscriptions (profile_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)", [person.id, endpoint, "p".repeat(40), "a".repeat(16)]);
    }
    await likeComment(db, actor, written.id);
    await likeComment(db, actor, quietComment.id);
    await rpc(db, actor, "set_follow($1::uuid, true)", [target.id]);

    const first = (await db.query("select public.claim_push_notifications(20) as r")).rows[0].r as Claimed;
    assert.deepEqual(first.map((item) => item.type).sort(), ["comment_like", "follow"]);
    assert.ok(first.every((item) => item.recipient_id === target.id), "only the person who turned it on");
    const liked = first.find((item) => item.type === "comment_like")!;
    assert.equal(liked.clip_id, clip, "a comment like points at the clip");
    assert.equal(liked.clip_kind, "photo");
    assert.equal(liked.actor_name, "Actor");
    assert.equal(liked.subscriptions.length, 1);

    // The same notifications are never handed out again, however often it is called.
    const second = (await db.query("select public.claim_push_notifications(20) as r")).rows[0].r as Claimed;
    assert.deepEqual(second, []);
  });
});

test("claim_push_notifications skips read notifications, old ones and people who turned notifications off entirely", async (t) => {
  await withDb(t, async (db) => {
    const [target, actor, owner] = [await newUser(db, "Skip"), await newUser(db, "Doer"), await newUser(db, "Place")];
    const clip = await newClip(db, owner);
    const written = await comment(db, target, clip);
    await db.query("update public.notifications set push_claimed_at = now()");
    await db.query("update public.profile_settings set web_push_enabled = true where profile_id = $1", [target.id]);
    await db.query("insert into public.push_subscriptions (profile_id, endpoint, p256dh, auth) values ($1, 'https://push.example/send/skip-endpoint-0003', $2, $3)", [target.id, "p".repeat(40), "a".repeat(16)]);

    await likeComment(db, actor, written.id);
    await db.query("update public.notifications set is_read = true where recipient_id = $1", [target.id]);
    assert.deepEqual((await db.query("select public.claim_push_notifications(20) as r")).rows[0].r, [], "already read in the app");

    await rpc(db, actor, "set_follow($1::uuid, true)", [target.id]);
    await db.query("update public.notifications set created_at = now() - interval '10 minutes' where recipient_id = $1 and push_claimed_at is null", [target.id]);
    assert.deepEqual((await db.query("select public.claim_push_notifications(20) as r")).rows[0].r, [], "too old to be worth a buzz");

    await rpc(db, actor, "set_follow($1::uuid, false)", [target.id]);
    await rpc(db, actor, "set_follow($1::uuid, true)", [target.id]);
    await db.query("update public.profile_settings set in_app_notifications = false where profile_id = $1", [target.id]);
    assert.deepEqual((await db.query("select public.claim_push_notifications(20) as r")).rows[0].r, [], "all notifications off means no browser notifications");
  });
});
