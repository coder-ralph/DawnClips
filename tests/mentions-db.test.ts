import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Phase 21 on a real Postgres engine (PGlite) running the actual supabase/schema.sql: finding @mentions in a text,
 * telling each mentioned person once, who can be suggested and resolved, the separate Title / Description limits of
 * edit_clip, and the mention notifications in the list, the unread count and the push claim.
 * Skipped when PGlite is missing:  npm i --no-save @electric-sql/pglite
 */

type Db = {
  exec: (sql: string) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  close: () => Promise<void>;
};

const schemaUrl = new URL("../supabase/schema.sql", import.meta.url);
const phase21Url = new URL("../supabase/schema-phase21.sql", import.meta.url);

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
type User = { id: string; sub: string; username: string };

async function newUser(db: Db, name: string): Promise<User> {
  counter += 1;
  const username = `${name}${counter}`.toLowerCase();
  const sub = `user_${username}`;
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, name, username]);
  return { id: rows[0].id as string, sub, username };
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

async function newClip(db: Db, owner: User, options: { description?: string; visibility?: string; kind?: "video" | "photo"; title?: string } = {}) {
  const kind = options.kind ?? "video";
  const { rows } = await db.query(
    "insert into public.clips (user_id, title, description, status, visibility, kind) values ($1, $2, $3, 'published', $4, $5) returning id",
    [owner.id, options.title ?? "Clip", options.description ?? "", options.visibility ?? "public", kind],
  );
  const id = rows[0].id as string;
  if (kind === "photo") {
    await db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, 0, 'image/webp', 1000, 10, 10)", [id]);
  }
  return id;
}

const comment = (db: Db, who: User, clip: string, text: string, parent: string | null = null) =>
  rpc<{ id: string }>(db, who, "add_comment($1::uuid, $2::uuid, $3)", [clip, parent, text]);
const record = async (db: Db, kind: string, target: string) =>
  Number((await db.query("select public.record_mentions($1, $2::uuid) as r", [kind, target])).rows[0].r);
const count = async (db: Db, to: User, type: string) =>
  Number((await db.query("select count(*)::int as n from public.notifications where recipient_id = $1 and type = $2", [to.id, type])).rows[0].n);
const handles = async (db: Db, text: string) => (await db.query("select public.extract_mention_handles($1) as r", [text])).rows[0].r as string[];

test("phase 21 is part of schema.sql, before phase 22", () => {
  const schema = readFileSync(schemaUrl, "utf8");
  const phase = readFileSync(phase21Url, "utf8");
  assert.ok(schema.includes(phase.trimEnd()), "schema.sql must contain schema-phase21.sql as written");
  assert.ok(schema.lastIndexOf(phase.trimEnd()) < schema.lastIndexOf("DawnClips Phase 22"), "phase 22 comes after phase 21");
});

test("mentions are found in text: distinct, lower case, in order; addresses and @@ are not mentions", async (t) => {
  await withDb(t, async (db) => {
    assert.deepEqual(await handles(db, "hi @Alice and @bob_2, again @alice"), ["alice", "bob_2"]);
    assert.deepEqual(await handles(db, "(@carol) @dave. @eve! \n@frank"), ["carol", "dave", "eve", "frank"]);
    assert.deepEqual(await handles(db, "mail me at name@host.com or a+b@host.com"), []);
    assert.deepEqual(await handles(db, "@@double and ab@c and @ab and @a_name_that_is_way_too_long_1"), []);
    assert.deepEqual(await handles(db, "see https://x.com/@someone and ./@path and a/@b"), []);
    assert.deepEqual(await handles(db, ""), []);
    assert.deepEqual(await handles(db, "@ghost1🔥"), ["ghost1"]);
  });
});

test("a post's description mentions someone: told once, however often they are named, never the author", async (t) => {
  await withDb(t, async (db) => {
    const [author, ana, ben, owner] = [await newUser(db, "Author"), await newUser(db, "Ana"), await newUser(db, "Ben"), await newUser(db, "Owner")];
    void owner;
    const clip = await newClip(db, author, {
      description: `Great game @${ana.username} and @${ana.username.toUpperCase()}, also @${ben.username}, thanks @${author.username}, and @nobody_here`,
    });
    assert.equal(await record(db, "clip", clip), 2, "ana and ben only");
    assert.equal(await count(db, ana, "mention_post"), 1, "named twice, told once");
    assert.equal(await count(db, ben, "mention_post"), 1);
    assert.equal(await count(db, author, "mention_post"), 0, "mentioning yourself tells nobody");
    const rows = await db.query("select count(*)::int as n from public.content_mentions where clip_id = $1", [clip]);
    assert.equal(rows.rows[0].n, 2);

    // Saving or publishing the same text again does not tell anyone again.
    assert.equal(await record(db, "clip", clip), 0);
    assert.equal(await count(db, ana, "mention_post"), 1);

    const list = await rpc<Array<{ type: string; reference_id: string; clip_kind: string; username: string; comment_id: string | null }>>(db, ana, "list_notifications(30)");
    const mention = list.find((item) => item.type === "mention_post");
    assert.ok(mention);
    assert.equal(mention.reference_id, clip, "the link opens the post");
    assert.equal(mention.clip_kind, "video");
    assert.equal(mention.username, author.username);
    assert.equal(mention.comment_id, null);
    assert.equal(await rpc(db, ana, "unread_notification_count()"), 1);
  });
});

test("only a published, visible post tells anyone; a title is not scanned", async (t) => {
  await withDb(t, async (db) => {
    const [author, ana, ben] = [await newUser(db, "Writer"), await newUser(db, "Ana"), await newUser(db, "Ben")];
    const privateClip = await newClip(db, author, { description: `hey @${ana.username}`, visibility: "private" });
    assert.equal(await record(db, "clip", privateClip), 0, "a private post cannot be opened by the mentioned person");
    const unlisted = await newClip(db, author, { description: `hey @${ben.username}`, visibility: "unlisted" });
    assert.equal(await record(db, "clip", unlisted), 1, "an unlisted post opens with its link");
    const titleOnly = await newClip(db, author, { title: `hello @${ana.username}`, description: "no mention here" });
    assert.equal(await record(db, "clip", titleOnly), 0);
    await db.query("update public.clips set status = 'pending' where id = $1", [titleOnly]);
    assert.equal(await record(db, "clip", titleOnly), 0);
    assert.equal(await count(db, ana, "mention_post"), 0);
    assert.equal(await record(db, "nonsense", titleOnly), 0);
  });
});

test("blocked, restricted, deleted accounts and the in-app switch keep a mention quiet; a reader of the post is still found", async (t) => {
  await withDb(t, async (db) => {
    const [author, blocked, restricted, gone, quiet, fine] = [
      await newUser(db, "Poster"),
      await newUser(db, "Blocked"),
      await newUser(db, "Restricted"),
      await newUser(db, "Gone"),
      await newUser(db, "Quiet"),
      await newUser(db, "Fine"),
    ];
    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [blocked.id, author.id]);
    await db.query("insert into public.profile_controls (owner_id, target_id, kind) values ($1, $2, 'restrict')", [restricted.id, author.id]);
    await db.query("update public.profiles set deleted_at = now(), deletion_status = 'deleted' where id = $1", [gone.id]);
    await db.query("update public.profile_settings set in_app_notifications = false where profile_id = $1", [quiet.id]);
    const clip = await newClip(db, author, {
      description: [blocked, restricted, gone, quiet, fine].map((person) => `@${person.username}`).join(" "),
    });
    await record(db, "clip", clip);
    for (const person of [blocked, restricted, gone, quiet]) assert.equal(await count(db, person, "mention_post"), 0, person.username);
    assert.equal(await count(db, fine, "mention_post"), 1);
  });
});

test("a comment mentions someone: told once, with the clip to open; own name and unknown names tell nobody", async (t) => {
  await withDb(t, async (db) => {
    const [owner, writer, ana] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Ana")];
    const clip = await newClip(db, owner, { kind: "photo" });
    const written = await comment(db, writer, clip, `@${ana.username} look! @${ana.username} again, and @${writer.username}, @missing_person`);
    assert.equal(await count(db, ana, "mention_comment"), 1);
    assert.equal(await count(db, writer, "mention_comment"), 0);
    assert.equal((await db.query("select count(*)::int as n from public.content_mentions where comment_id = $1", [written.id])).rows[0].n, 1);

    const list = await rpc<Array<{ type: string; reference_id: string; comment_id: string; clip_kind: string; username: string }>>(db, ana, "list_notifications(30)");
    const mention = list.find((item) => item.type === "mention_comment");
    assert.ok(mention);
    assert.equal(mention.reference_id, clip, "reference_id is the clip");
    assert.equal(mention.comment_id, written.id);
    assert.equal(mention.clip_kind, "photo");
    assert.equal(mention.username, writer.username);
    assert.equal(await rpc(db, ana, "unread_notification_count()"), 1);

    // The comment is deleted: its mention is neither listed nor counted.
    await rpc(db, writer, "delete_comment($1::uuid)", [written.id]);
    assert.equal(await rpc(db, ana, "unread_notification_count()"), 0);
    const after = await rpc<Array<{ type: string }>>(db, ana, "list_notifications(30)");
    assert.ok(!after.some((item) => item.type === "mention_comment"));
  });
});

test("a reply can mention too; the owner, named in it, gets the mention and not also the reply (phase 26)", async (t) => {
  await withDb(t, async (db) => {
    const [owner, writer, ana] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Ana")];
    const clip = await newClip(db, owner);
    const top = await comment(db, owner, clip, "first");
    await comment(db, writer, clip, `@${ana.username} @${owner.username}`, top.id);
    assert.equal(await count(db, ana, "mention_comment"), 1);
    assert.equal(await count(db, owner, "mention_comment"), 1);
    assert.equal(await count(db, owner, "reply"), 0, "one notification per person: the mention replaces the reply");
  });
});

test("editing a comment tells only the people it newly names, and never twice", async (t) => {
  await withDb(t, async (db) => {
    const [owner, writer, ana, ben] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Ana"), await newUser(db, "Ben")];
    const clip = await newClip(db, owner);
    const written = await comment(db, writer, clip, `hello @${ana.username}`);
    assert.equal(await count(db, ana, "mention_comment"), 1);
    await rpc(db, writer, "edit_comment($1::uuid, $2)", [written.id, `hello @${ana.username} and @${ben.username}`]);
    assert.equal(await count(db, ana, "mention_comment"), 1, "ana was already told");
    assert.equal(await count(db, ben, "mention_comment"), 1);
    // Take the mention out and put it back: still told once, so an edit cannot be used to nudge someone again and again.
    await rpc(db, writer, "edit_comment($1::uuid, $2)", [written.id, "no names now"]);
    await rpc(db, writer, "edit_comment($1::uuid, $2)", [written.id, `@${ben.username} is back`]);
    assert.equal(await count(db, ben, "mention_comment"), 1);
  });
});

test("a comment on a private post tells nobody who cannot open it", async (t) => {
  await withDb(t, async (db) => {
    const [owner, ana] = [await newUser(db, "Host"), await newUser(db, "Ana")];
    const clip = await newClip(db, owner, { visibility: "private" });
    await comment(db, owner, clip, `@${ana.username} you cannot see this`);
    assert.equal(await count(db, ana, "mention_comment"), 0);
  });
});

test("at most 10 people are told by one text", async (t) => {
  await withDb(t, async (db) => {
    const author = await newUser(db, "Spammer");
    const people: User[] = [];
    for (let index = 0; index < 13; index += 1) people.push(await newUser(db, "Crowd"));
    const clip = await newClip(db, author, { description: people.map((person) => `@${person.username}`).join(" ") });
    assert.equal(await record(db, "clip", clip), 10);
  });
});

test("mention_suggestions: the people you follow first, then a search by username or name; never yourself, a blocked or a deleted account", async (t) => {
  await withDb(t, async (db) => {
    const [me, friend, stranger, blocked, gone] = [await newUser(db, "Zed"), await newUser(db, "Zfriend"), await newUser(db, "Zstranger"), await newUser(db, "Zblocked"), await newUser(db, "Zgone")];
    await db.query("insert into public.follows (follower_id, following_id) values ($1, $2)", [me.id, friend.id]);
    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [blocked.id, me.id]);
    await db.query("update public.profiles set deleted_at = now(), deletion_status = 'deleted' where id = $1", [gone.id]);

    const empty = await rpc<{ scope: string; people: Array<{ username: string; following: boolean; followers: number | null }> }>(db, me, "mention_suggestions('', 8)");
    assert.equal(empty.scope, "following");
    assert.deepEqual(empty.people.map((person) => person.username), [friend.username]);
    assert.equal(empty.people[0].following, true);

    const found = await rpc<{ scope: string; people: Array<{ username: string; display_name: string; following: boolean }> }>(db, me, "mention_suggestions('z', 8)");
    assert.equal(found.scope, "all");
    const names = found.people.map((person) => person.username);
    assert.equal(names[0], friend.username, "people you follow come first");
    assert.ok(names.includes(stranger.username));
    assert.ok(!names.includes(me.username), "not yourself");
    assert.ok(!names.includes(blocked.username), "not someone who blocked you");
    assert.ok(!names.includes(gone.username), "not a deleted account");
    assert.ok(found.people.every((person) => !("rank_following" in person)));

    // "@" in front is ignored, a name (not only a username) matches, and LIKE wildcards are plain characters.
    const withAt = await rpc<{ people: Array<{ username: string }> }>(db, me, `mention_suggestions('@${stranger.username}', 8)`);
    assert.deepEqual(withAt.people.map((person) => person.username), [stranger.username]);
    const wildcard = await rpc<{ people: unknown[] }>(db, me, "mention_suggestions('%', 8)");
    assert.deepEqual(wildcard.people, []);
    const underscore = await rpc<{ people: unknown[] }>(db, me, "mention_suggestions('_', 8)");
    assert.deepEqual(underscore.people, []);
    const limited = await rpc<{ people: unknown[] }>(db, me, "mention_suggestions('z', 1)");
    assert.equal(limited.people.length, 1);

    // Signed out: nothing. And the browser cannot call the writer.
    const anon = await rpc<{ scope: string; people: unknown[] }>(db, null, "mention_suggestions('z', 8)").catch((error: unknown) => (error instanceof Error ? error.message : "error"));
    assert.match(String(typeof anon === "string" ? anon : JSON.stringify(anon)), /permission denied|"people":\[\]/);
    await assert.rejects(rpc(db, me, "record_mentions('clip', gen_random_uuid())"), /permission denied/);
    await assert.rejects(asUser(db, me.sub, () => db.query("select * from public.content_mentions")), /permission denied/);
  });
});

test("resolve_mentions returns only real, visible accounts and works signed out", async (t) => {
  await withDb(t, async (db) => {
    const [me, real, blocked, gone] = [await newUser(db, "Reader"), await newUser(db, "Real"), await newUser(db, "Hidden"), await newUser(db, "Deleted")];
    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [blocked.id, me.id]);
    await db.query("update public.profiles set deleted_at = now(), deletion_status = 'deleted' where id = $1", [gone.id]);
    const ask = [real.username.toUpperCase(), blocked.username, gone.username, "nobody_at_all", "no", "bad name!"];
    const signedIn = await rpc<Array<{ username: string }>>(db, me, "resolve_mentions($1::text[])", [ask]);
    assert.deepEqual(signedIn.map((item) => item.username), [real.username]);
    const signedOut = await rpc<Array<{ username: string }>>(db, null, "resolve_mentions($1::text[])", [ask]);
    assert.deepEqual(signedOut.map((item) => item.username).sort(), [blocked.username, real.username].sort());
    assert.deepEqual(await rpc(db, me, "resolve_mentions($1::text[])", [[]]), []);
  });
});

test("edit_clip: title up to 90 and description up to 500 on their own; an older, longer field may stay as it is", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Editor");
    const edit = (clip: string, title: string, description: string) =>
      rpc(db, owner, "edit_clip($1::uuid, $2, $3, '{}'::text[])", [clip, title, description]);
    const clip = await newClip(db, owner, { kind: "photo", title: "short" });
    await edit(clip, "t".repeat(90), "d".repeat(500));
    await assert.rejects(edit(clip, "t".repeat(91), "ok"), /invalid clip/);
    await assert.rejects(edit(clip, "ok", "d".repeat(501)), /invalid clip/);

    // A post saved under the earlier limits (a 110-character title, a 700-character description) can still be edited.
    const old = await newClip(db, owner, { kind: "photo", title: "o".repeat(110), description: "p".repeat(700) });
    await db.query("update public.clips set description = $2 where id = $1", [old, "p".repeat(700)]);
    await edit(old, "o".repeat(110), "p".repeat(700));
    await assert.rejects(edit(old, "n".repeat(111), "p".repeat(700)), /invalid clip/);
    await assert.rejects(edit(old, "o".repeat(110), "q".repeat(701)), /invalid clip/, "another over-long text is not allowed");
    await edit(old, "o".repeat(110), "now short");

    // The 15-minute window and the first line rule for videos are unchanged.
    const video = await newClip(db, owner, { title: "v" });
    await assert.rejects(edit(video, "", "x"), /invalid clip/);
    await db.query("update public.clips set published_at = now() - interval '20 minutes' where id = $1", [video]);
    await assert.rejects(edit(video, "late", "x"), /edit window/);
  });
});

test("editing a post's description tells only the people it newly names", async (t) => {
  await withDb(t, async (db) => {
    const [owner, ana, ben] = [await newUser(db, "Editor"), await newUser(db, "Ana"), await newUser(db, "Ben")];
    const clip = await newClip(db, owner, { kind: "photo", description: "" });
    const edit = (description: string) => rpc(db, owner, "edit_clip($1::uuid, 'Title', $2, '{}'::text[])", [clip, description]);
    await edit(`thanks @${ana.username}`);
    assert.equal(await count(db, ana, "mention_post"), 1);
    await edit(`thanks @${ana.username} and @${ben.username}`);
    assert.equal(await count(db, ana, "mention_post"), 1);
    assert.equal(await count(db, ben, "mention_post"), 1);
    // Saving with no change tells nobody.
    await edit(`thanks @${ana.username} and @${ben.username}`);
    assert.equal(await count(db, ben, "mention_post"), 1);
  });
});

test("the push claim carries both mention types with the clip to open", async (t) => {
  await withDb(t, async (db) => {
    const [owner, writer, target] = [await newUser(db, "Host"), await newUser(db, "Writer"), await newUser(db, "Target")];
    await db.query("update public.notifications set push_claimed_at = now()");
    await db.query("update public.profile_settings set web_push_enabled = true where profile_id = $1", [target.id]);
    await db.query("insert into public.push_subscriptions (profile_id, endpoint, p256dh, auth) values ($1, $2, $3, $4)", [target.id, "https://push.example/send/mention-endpoint-0001", "p".repeat(40), "a".repeat(16)]);
    const post = await newClip(db, writer, { kind: "photo", description: `hi @${target.username}` });
    await record(db, "clip", post);
    const clip = await newClip(db, owner);
    await comment(db, writer, clip, `look @${target.username}`);

    const claimed = (await db.query("select public.claim_push_notifications(20) as r")).rows[0].r as Array<{ type: string; clip_id: string; clip_kind: string; actor_name: string }>;
    const byType = Object.fromEntries(claimed.map((item) => [item.type, item]));
    assert.equal(byType.mention_post.clip_id, post);
    assert.equal(byType.mention_post.clip_kind, "photo");
    assert.equal(byType.mention_comment.clip_id, clip, "a comment mention points at the clip");
    assert.equal(byType.mention_comment.clip_kind, "video");
    assert.equal(byType.mention_post.actor_name, "Writer");
  });
});

test("notifications accept only the known types", async (t) => {
  await withDb(t, async (db) => {
    const [a, b] = [await newUser(db, "A"), await newUser(db, "B")];
    await assert.rejects(db.query("insert into public.notifications (recipient_id, actor_id, type) values ($1, $2, 'mention')", [a.id, b.id]), /notifications_type_check/);
    await db.query("insert into public.notifications (recipient_id, actor_id, type) values ($1, $2, 'mention_post')", [a.id, b.id]);
    await db.query("insert into public.notifications (recipient_id, actor_id, type) values ($1, $2, 'mention_comment')", [a.id, b.id]);
  });
});
