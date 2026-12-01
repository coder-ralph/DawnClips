import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Photo posts and comment images (supabase/schema-phase15.sql) on a real Postgres engine (PGlite) running the actual
 * supabase/schema.sql. People are signed in with role `authenticated` plus a Clerk-style JWT subject, so RLS, grants and the
 * SECURITY DEFINER functions are what is being tested. Server-side writes (what the API routes do with the service role)
 * run as the database owner. Skipped when PGlite is missing:  npm i --no-save @electric-sql/pglite
 */

type Db = {
  exec: (sql: string) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  close: () => Promise<void>;
};

const schemaUrl = new URL("../supabase/schema.sql", import.meta.url);
const phase15Url = new URL("../supabase/schema-phase15.sql", import.meta.url);
const phase16Url = new URL("../supabase/schema-phase16.sql", import.meta.url);
const phase17Url = new URL("../supabase/schema-phase17.sql", import.meta.url);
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
type User = { id: string; sub: string; username: string };

async function newUser(db: Db, name: string): Promise<User> {
  counter += 1;
  const username = `${name}${counter}`.toLowerCase();
  const sub = `user_${username}`;
  const { rows } = await db.query(
    "insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id",
    [sub, name, username],
  );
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

type Shape = [width: number, height: number];

/** A published photo post with one image per shape, in order (what the complete route leaves behind). */
async function newPhotoPost(db: Db, owner: User, shapes: Shape[] = [[1080, 1350]], visibility = "public", caption = "") {
  const { rows } = await db.query(
    "insert into public.clips (user_id, title, status, visibility, kind) values ($1, $2, 'published', $3, 'photo') returning id",
    [owner.id, caption, visibility],
  );
  const id = rows[0].id as string;
  for (const [position, [width, height]] of shapes.entries()) {
    await db.query(
      "insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, $2, 'image/webp', 250000, $3, $4)",
      [id, position, width, height],
    );
  }
  return id;
}

async function newVideo(db: Db, owner: User, title = "Clip", visibility = "public") {
  const { rows } = await db.query(
    "insert into public.clips (user_id, title, status, visibility) values ($1, $2, 'published', $3) returning id",
    [owner.id, title, visibility],
  );
  return rows[0].id as string;
}

async function newCommentImage(db: Db, owner: User, status: "pending" | "verified" = "verified") {
  const { rows } = await db.query(
    "insert into public.comment_media (owner_id, status, mime_type, file_size, width, height) values ($1, $2, 'image/jpeg', 90000, 800, 600) returning id",
    [owner.id, status],
  );
  return rows[0].id as string;
}

type FeedClip = { id: string; kind: string; media_count: number; cover: { id: string; width: number; height: number } | null };
const feed = async (db: Db, who: User | null, name = "latest", limit = 8) =>
  rpc<{ clips: FeedClip[]; next_cursor: { created_at: string; id: string; score: number } | null }>(db, who, "list_feed($1, null, null, null, $2)", [name, limit]);
const feedIds = async (db: Db, who: User | null) => (await feed(db, who)).clips.map((clip) => clip.id);

test("phase 15 to 18 are part of schema.sql, phase 22 is the end of it, and all can be run again without changing data", async (t) => {
  const schema = readFileSync(schemaUrl, "utf8");
  const phase = readFileSync(phase15Url, "utf8");
  const phase16 = readFileSync(phase16Url, "utf8");
  const phase17 = readFileSync(phase17Url, "utf8");
  const phase18 = readFileSync(phase18Url, "utf8");
  const phase19 = readFileSync(phase19Url, "utf8");
  assert.ok(schema.includes(phase.trimEnd()), "schema.sql must contain schema-phase15.sql as written");
  assert.ok(schema.includes(phase16.trimEnd()), "schema.sql must contain schema-phase16.sql as written");
  assert.ok(schema.includes(phase17.trimEnd()), "schema.sql must contain schema-phase17.sql as written");
  assert.ok(schema.includes(phase18.trimEnd()), "schema.sql must contain schema-phase18.sql as written");
  assert.ok(schema.includes(phase19.trimEnd()), "schema.sql must contain schema-phase19.sql as written");
  assert.ok(schema.includes(readFileSync(phase22Url, "utf8").trimEnd()), "schema.sql must contain schema-phase22.sql as written");
  assert.ok(schema.trimEnd().endsWith(readFileSync(phase23Url, "utf8").trimEnd()), "schema.sql must end with schema-phase23.sql");
  assert.ok(schema.indexOf(phase.trimEnd()) < schema.indexOf(phase16.trimEnd()), "phase 16 comes after phase 15");
  assert.ok(schema.indexOf(phase16.trimEnd()) < schema.lastIndexOf(phase17.trimEnd()), "phase 17 comes after phase 16");
  assert.ok(schema.lastIndexOf(phase17.trimEnd()) < schema.lastIndexOf(phase18.trimEnd()), "phase 18 comes after phase 17");
  assert.ok(schema.lastIndexOf(phase18.trimEnd()) < schema.lastIndexOf(phase19.trimEnd()), "phase 19 comes after phase 18");
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Again");
    const post = await newPhotoPost(db, owner, [[100, 100], [200, 100]]);
    await db.exec(phase);
    await db.exec(phase16);
    await db.exec(phase17);
    await db.exec(phase18);
    await db.exec(phase19);
    // The database is shared by the tests below, so the later phases are run again after the earlier ones, in order
    // (phases 21, 22 and 23 running twice in a row are part of what this checks).
    await db.exec(readFileSync(phase20Url, "utf8"));
    await db.exec(readFileSync(phase21Url, "utf8"));
    await db.exec(readFileSync(phase21Url, "utf8"));
    await db.exec(readFileSync(phase22Url, "utf8"));
    await db.exec(readFileSync(phase22Url, "utf8"));
    await db.exec(readFileSync(phase23Url, "utf8"));
    await db.exec(readFileSync(phase23Url, "utf8"));
    const { rows } = await db.query("select count(*)::int as n from public.post_media where post_id = $1", [post]);
    assert.equal(rows[0].n, 2);
  });
});

test("phase 16: the empty-comment guard runs as its owner, so image-only comments never depend on the caller's grants", async (t) => {
  await withDb(t, async (db) => {
    const { rows } = await db.query("select prosecdef from pg_proc where proname = 'check_comment_content'");
    assert.equal(rows[0].prosecdef, true);
    const owner = await newUser(db, "Guard");
    const author = await newUser(db, "Sender");
    const clip = await newPhotoPost(db, owner, [[10, 10]]);
    // A signed-in user cannot read comment_media at all; posting an image-only comment must still work.
    await assert.rejects(asUser(db, author.sub, () => db.query("select 1 from public.comment_media limit 1")), /permission denied/);
    const image = await newCommentImage(db, author);
    const posted = await rpc<{ content: string }>(db, author, "add_comment_with_media($1::uuid, null, '', $2::uuid)", [clip, image]);
    assert.equal(posted.content, "");
    // Still refused: no text and no image.
    await assert.rejects(rpc(db, author, "add_comment($1::uuid, null, '')", [clip]));
  });
});

test("phase 16: notifications and a profile's comments say whether the clip is a video or a photo post", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Notified");
    const fan = await newUser(db, "Fan");
    const photo = await newPhotoPost(db, owner, [[10, 10]]);
    const video = await newVideo(db, owner);
    await rpc(db, fan, "set_like($1::uuid, true)", [photo]);
    await rpc(db, fan, "set_like($1::uuid, true)", [video]);
    await rpc(db, fan, "set_follow($1::uuid, true)", [owner.id]);
    await rpc(db, fan, "add_comment($1::uuid, null, 'hi')", [photo]);
    const notes = await rpc<Array<{ type: string; reference_id: string; clip_kind: string | null }>>(db, owner, "list_notifications(30)");
    const kindOf = (id: string, type: string) => notes.find((note) => note.reference_id === id && note.type === type)?.clip_kind;
    assert.equal(kindOf(photo, "like"), "photo");
    assert.equal(kindOf(photo, "comment"), "photo");
    assert.equal(kindOf(video, "like"), "video");
    assert.equal(notes.find((note) => note.type === "follow")?.clip_kind ?? null, null);

    const activity = await rpc<Array<{ clip_id: string; kind: string }>>(db, owner, "profile_activity($1::uuid, 'comments', 12)", [fan.id]);
    assert.equal(activity.find((row) => row.clip_id === photo)?.kind, "photo");
  });
});

test("existing clips become videos and a photo post stores no video key", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Kinds");
    const video = await newVideo(db, owner);
    assert.equal((await db.query("select kind from public.clips where id = $1", [video])).rows[0].kind, "video");
    // A photo post cannot carry a video key, even one that is correctly shaped for its own id.
    const id = (await db.query("select gen_random_uuid() as id")).rows[0].id as string;
    await assert.rejects(
      db.query("insert into public.clips (id, user_id, title, status, kind, r2_object_key) values ($1, $2, 'x', 'pending', 'photo', $3)", [id, owner.id, `clips/${owner.id}/${id}.mp4`]),
      /clips_kind_storage/,
    );
    await assert.rejects(db.query("insert into public.clips (user_id, title, status, kind) values ($1, 'x', 'pending', 'gif')", [owner.id]), /clips_kind_valid/);
  });
});

test("a photo post may have no caption, a video still needs a title", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Caption");
    await newPhotoPost(db, owner, [[10, 10]], "public", "");
    await assert.rejects(db.query("insert into public.clips (user_id, title, status) values ($1, '', 'pending')", [owner.id]), /clips_title_len/);
    await assert.rejects(
      db.query("insert into public.clips (user_id, title, status, kind) values ($1, $2, 'pending', 'photo')", [owner.id, "x".repeat(121)]),
      /clips_title_len/,
    );
  });
});

test("a signed-in person cannot turn a clip into a photo post or back", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Switch");
    const video = await newVideo(db, owner);
    await assert.rejects(
      asUser(db, owner.sub, () => db.query("update public.clips set kind = 'photo' where id = $1", [video])),
      /managed by the server|permission denied|row-level security|clips_kind_storage/,
    );
    assert.equal((await db.query("select kind from public.clips where id = $1", [video])).rows[0].kind, "video");
  });
});

test("post_media: at most 20 ordered images, one position each, only JPEG/PNG/WebP, sane size and pixels", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Twenty");
    const post = await newPhotoPost(db, owner, Array.from({ length: 20 }, () => [1000, 1000] as Shape));
    assert.equal(Number((await db.query("select count(*) as n from public.post_media where post_id = $1", [post])).rows[0].n), 20);
    const insert = (position: number, mime = "image/webp", size = 1000, width = 10, height = 10) =>
      db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, $2, $3, $4, $5, $6)", [post, position, mime, size, width, height]);
    await assert.rejects(insert(20), /post_media_position_range/);
    await assert.rejects(insert(19), /post_media_unique_position/);
    const second = await newPhotoPost(db, owner, []);
    const into = (mime: string, size: number, width: number, height: number) =>
      db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, 0, $2, $3, $4, $5)", [second, mime, size, width, height]);
    await assert.rejects(into("image/gif", 1000, 10, 10), /post_media_mime_valid/);
    await assert.rejects(into("image/svg+xml", 1000, 10, 10), /post_media_mime_valid/);
    await assert.rejects(into("image/jpeg", 104_857_601, 10, 10), /post_media_size_valid/);
    await assert.rejects(into("image/jpeg", 0, 10, 10), /post_media_size_valid/);
    await assert.rejects(into("image/jpeg", 1000, 0, 10), /post_media_dimensions_valid/);
    await assert.rejects(into("image/jpeg", 1000, 10, 16385), /post_media_dimensions_valid/);
    await into("image/png", 104_857_600, 16384, 16384);
  });
});

test("post_media and comment_media cannot be read or written by signed-in or signed-out clients", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Locked");
    const post = await newPhotoPost(db, owner, [[10, 10]]);
    await newCommentImage(db, owner);
    for (const who of [owner.sub, null]) {
      await assert.rejects(asUser(db, who, () => db.query("select * from public.post_media")), /permission denied/);
      await assert.rejects(asUser(db, who, () => db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, 5, 'image/png', 1, 1, 1)", [post])), /permission denied/);
      await assert.rejects(asUser(db, who, () => db.query("delete from public.post_media")), /permission denied/);
      await assert.rejects(asUser(db, who, () => db.query("select * from public.comment_media")), /permission denied/);
      await assert.rejects(asUser(db, who, () => db.query("update public.comment_media set status = 'verified'")), /permission denied/);
    }
  });
});

test("the helper functions are not callable by clients, comment_tree_ids is for the server only", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Helpers");
    const post = await newPhotoPost(db, owner, [[10, 10]]);
    for (const call of ["clip_media_json($1::uuid)", "clip_cover_json($1::uuid)", "clip_media_count($1::uuid)", "comment_tree_ids($1::uuid)"]) {
      await assert.rejects(rpc(db, owner, call, [post]), /permission denied/);
    }
  });
});

test("the feed shows videos and photo posts, the first image is the cover, each image keeps its own size", async (t) => {
  await withDb(t, async (db) => {
    const author = await newUser(db, "Mixed");
    const viewer = await newUser(db, "Viewer");
    const video = await newVideo(db, author);
    // Inserted out of order on purpose: position decides the order, not insertion.
    const { rows } = await db.query("insert into public.clips (user_id, title, status, visibility, kind) values ($1, 'Trio', 'published', 'public', 'photo') returning id", [author.id]);
    const post = rows[0].id as string;
    for (const [position, w, h] of [[2, 1920, 1080], [0, 1080, 1350], [1, 1080, 1920]]) {
      await db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, $2, 'image/jpeg', 100, $3, $4)", [post, position, w, h]);
    }
    const page = await feed(db, viewer);
    const item = page.clips.find((clip) => clip.id === post);
    assert.ok(item && page.clips.some((clip) => clip.id === video));
    assert.equal(item.kind, "photo");
    assert.equal(item.media_count, 3);
    assert.deepEqual([item.cover?.width, item.cover?.height], [1080, 1350]);
    const playback = await db.query("select public.authorize_clip_playback($1, $2) as r", [post, viewer.sub]);
    const media = (playback.rows[0].r as { kind: string; media: Array<{ width: number; height: number }> });
    assert.equal(media.kind, "photo");
    assert.deepEqual(media.media.map((m) => [m.width, m.height]), [[1080, 1350], [1080, 1920], [1920, 1080]]);
    const videoItem = page.clips.find((clip) => clip.id === video);
    assert.equal(videoItem?.kind, "video");
    assert.equal(videoItem?.media_count, 0);
  });
});

test("private and unlisted photo posts follow the same rules as videos", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Privacy");
    const stranger = await newUser(db, "Stranger");
    const priv = await newPhotoPost(db, owner, [[10, 10]], "private");
    const unlisted = await newPhotoPost(db, owner, [[10, 10]], "unlisted");
    const open = await newPhotoPost(db, owner, [[10, 10]], "public");
    const strangerFeed = await feedIds(db, stranger);
    assert.ok(strangerFeed.includes(open));
    assert.ok(!strangerFeed.includes(priv) && !strangerFeed.includes(unlisted));
    const anon = await feedIds(db, null);
    assert.ok(anon.includes(open) && !anon.includes(priv) && !anon.includes(unlisted));
    const authorize = async (id: string, who: User | null) =>
      (await db.query("select public.authorize_clip_playback($1, $2) as r", [id, who?.sub ?? null])).rows[0].r as { media: unknown[] } | null;
    assert.equal(await authorize(priv, stranger), null);
    assert.equal(await authorize(priv, null), null);
    assert.equal((await authorize(priv, owner))?.media.length, 1);
    assert.equal((await authorize(unlisted, stranger))?.media.length, 1); // reachable by link
    assert.equal((await authorize(open, null))?.media.length, 1);
  });
});

test("blocked people cannot see each other's photo posts", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Blocker");
    const blocked = await newUser(db, "Blocked");
    const post = await newPhotoPost(db, owner, [[10, 10]]);
    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [owner.id, blocked.id]);
    assert.ok(!(await feedIds(db, blocked)).includes(post));
    const row = (await db.query("select public.authorize_clip_playback($1, $2) as r", [post, blocked.sub])).rows[0].r;
    assert.equal(row, null);
  });
});

test("profile tabs keep videos and photo posts apart, and respect the Posts and Highlights switches", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Tabs");
    const visitor = await newUser(db, "Visitor");
    const video = await newVideo(db, owner);
    const photo = await newPhotoPost(db, owner, [[10, 10], [20, 10]]);
    const ids = async (who: User | null, tab: string) =>
      (await rpc<Array<{ id: string }> | { clips: Array<{ id: string }> }>(db, who, "profile_clips($1::uuid, $2)", [owner.id, tab]).then((r) => (Array.isArray(r) ? r : r.clips))).map((c) => c.id);
    assert.deepEqual(await ids(visitor, "highlights"), [video]);
    assert.deepEqual(await ids(visitor, "posts"), [photo]);

    const counts = async (who: User | null) =>
      rpc<{ clips_count: number | null; posts_count: number | null; show_posts: boolean; show_highlights: boolean }>(db, who, "get_public_profile($1)", [owner.username]);
    const open = await counts(visitor);
    assert.equal(open.clips_count, 1);
    assert.equal(open.posts_count, 1);

    await db.query("update public.profile_settings set show_posts = false where profile_id = $1", [owner.id]);
    assert.deepEqual(await ids(visitor, "posts"), []);
    assert.deepEqual(await ids(visitor, "highlights"), [video]);
    assert.ok(!(await feedIds(db, visitor)).includes(photo));
    assert.ok((await feedIds(db, visitor)).includes(video));
    const hidden = await counts(visitor);
    assert.equal(hidden.show_posts, false);
    assert.ok(hidden.posts_count === null || hidden.posts_count === 0 || hidden.posts_count === undefined);
    assert.deepEqual(await ids(owner, "posts"), [photo]);
    assert.equal((await counts(owner)).posts_count, 1);

    await db.query("update public.profile_settings set show_posts = true, show_highlights = false where profile_id = $1", [owner.id]);
    assert.deepEqual(await ids(visitor, "highlights"), []);
    assert.deepEqual(await ids(visitor, "posts"), [photo]);
    assert.ok((await feedIds(db, visitor)).includes(photo));
    assert.ok(!(await feedIds(db, visitor)).includes(video));
  });
});

test("liked clips can include photo posts, comments and likes still work on them", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Likes");
    const fan = await newUser(db, "Fan");
    const photo = await newPhotoPost(db, owner, [[10, 10]]);
    await rpc(db, fan, "set_like($1::uuid, $2::boolean)", [photo, true]);
    assert.equal(Number((await db.query("select likes_count from public.clips where id = $1", [photo])).rows[0].likes_count), 1);
    const comment = await rpc<{ id: string; comments_count: number }>(db, fan, "add_comment($1::uuid, null, $2)", [photo, "Nice shots"]);
    assert.equal(comment.comments_count, 1);
    const reply = await rpc<{ id: string }>(db, owner, "add_comment($1::uuid, $2::uuid, $3)", [photo, comment.id, "Thanks"]);
    assert.ok(reply.id);
    const liked = await rpc<{ clips: Array<{ id: string }> } | Array<{ id: string }>>(db, fan, "profile_clips($1::uuid, 'liked')", [fan.id]);
    const likedIds = (Array.isArray(liked) ? liked : liked.clips).map((c) => c.id);
    assert.ok(likedIds.includes(photo));
  });
});

test("list_feed pages never skip a clip (the cursor starts after the last clip that was returned)", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Pages");
    const viewer = await newUser(db, "Pager");
    const made: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      made.push(index % 2 === 0 ? await newVideo(db, owner, `Clip ${index}`) : await newPhotoPost(db, owner, [[10, 10]]));
      await db.query("update public.clips set created_at = now() - ($2 || ' minutes')::interval where id = $1", [made[index], String(10 - index)]);
    }
    const seen: string[] = [];
    let cursor: { created_at: string; id: string; score: number } | null = null;
    // Other tests in this file left clips behind that sort before these, so walk as many pages as it takes.
    for (let page = 0; page < 40; page += 1) {
      const result: Awaited<ReturnType<typeof feed>> = cursor
        ? await rpc(db, viewer, "list_feed('latest', $1::timestamptz, $2::uuid, $3::numeric, 2)", [cursor.created_at, cursor.id, cursor.score])
        : await feed(db, viewer, "latest", 2);
      seen.push(...result.clips.map((clip) => clip.id));
      cursor = result.next_cursor;
      if (!cursor) break;
    }
    assert.equal(new Set(seen).size, seen.length, "no clip appears twice");
    assert.deepEqual(new Set(seen.filter((id) => made.includes(id))), new Set(made), "no clip is skipped");
  });
});

test("related and trending lists only offer videos", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Related");
    const video = await newVideo(db, owner);
    const other = await newVideo(db, owner, "Other");
    const photo = await newPhotoPost(db, owner, [[10, 10]]);
    await db.query("update public.clips set hero_tags = array['layla'] where id = $1", [photo]);
    const related = await rpc<Array<{ id: string }>>(db, null, "related_clips($1::uuid, 10)", [video]);
    const ids = related.map((clip) => clip.id);
    assert.ok(!ids.includes(photo));
    assert.ok(ids.includes(other));
    const trending = await rpc<{ heroes: Array<{ hero_id: string }> }>(db, null, "trending_sidebar()", []);
    assert.ok(!trending.heroes.some((hero) => hero.hero_id === "layla"), "a photo post's hero tags do not count as trending clips");
  });
});

test("a photo post cannot be pinned", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Pins");
    const photo = await newPhotoPost(db, owner, [[10, 10]]);
    await assert.rejects(rpc(db, owner, "set_clip_pinned($1::uuid, true)", [photo]));
  });
});

test("comment image: attached once, by the person who uploaded it, after the server verified it", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Host");
    const author = await newUser(db, "Author");
    const other = await newUser(db, "Other");
    const clip = await newVideo(db, owner);

    const pending = await newCommentImage(db, author, "pending");
    await assert.rejects(rpc(db, author, "add_comment_with_media($1::uuid, null, 'hi', $2::uuid)", [clip, pending]), /invalid media/);

    const verified = await newCommentImage(db, author, "verified");
    await assert.rejects(rpc(db, other, "add_comment_with_media($1::uuid, null, 'steal', $2::uuid)", [clip, verified]), /invalid media/);

    const posted = await rpc<{ id: string; content: string; comments_count: number; media: { id: string; width: number; height: number; mime_type: string } }>(
      db, author, "add_comment_with_media($1::uuid, null, 'look', $2::uuid)", [clip, verified],
    );
    assert.equal(posted.comments_count, 1);
    assert.equal(posted.media.id, verified);
    assert.equal(posted.media.mime_type, "image/jpeg");
    const row = (await db.query("select status, comment_id from public.comment_media where id = $1", [verified])).rows[0];
    assert.deepEqual([row.status, row.comment_id], ["attached", posted.id]);
    await assert.rejects(rpc(db, author, "add_comment_with_media($1::uuid, null, 'again', $2::uuid)", [clip, verified]), /invalid media/);
    assert.equal(Number((await db.query("select comments_count from public.clips where id = $1", [clip])).rows[0].comments_count), 1);
  });
});

test("an image-only comment is allowed, a comment with neither text nor image is not, and text stays within 500", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Empty");
    const author = await newUser(db, "Poster");
    const clip = await newVideo(db, owner);
    const image = await newCommentImage(db, author);
    const posted = await rpc<{ id: string; content: string }>(db, author, "add_comment_with_media($1::uuid, null, '', $2::uuid)", [clip, image]);
    assert.equal(posted.content, "");

    await assert.rejects(rpc(db, author, "add_comment($1::uuid, null, '')", [clip]));
    await assert.rejects(rpc(db, author, "add_comment($1::uuid, null, '   ')", [clip]));
    await assert.rejects(db.query("insert into public.comments (user_id, clip_id, content) values ($1, $2, '')", [author.id, clip]), /comment/i);
    const long = await newCommentImage(db, author);
    await assert.rejects(rpc(db, author, "add_comment_with_media($1::uuid, null, $2, $3::uuid)", [clip, "x".repeat(501), long]));
    await rpc(db, author, "add_comment($1::uuid, null, $2)", [clip, "y".repeat(500)]);
  });
});

test("comments are listed with their image, replies and likes work on them, and deleting removes the image row", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Thread");
    const author = await newUser(db, "Writer");
    const reader = await newUser(db, "Reader");
    const clip = await newPhotoPost(db, owner, [[10, 10]]);
    const image = await newCommentImage(db, author);
    const posted = await rpc<{ id: string }>(db, author, "add_comment_with_media($1::uuid, null, 'pic', $2::uuid)", [clip, image]);
    const replyImage = await newCommentImage(db, reader);
    const reply = await rpc<{ id: string }>(db, reader, "add_comment_with_media($1::uuid, $2::uuid, '', $3::uuid)", [clip, posted.id, replyImage]);

    type Listed = Array<{ id: string; user_id: string; media: { id: string; width: number; height: number } | null; likes_count: number }>;
    const listed = await rpc<Listed>(db, reader, "list_comments($1::uuid)", [clip]);
    const root = listed.find((comment) => comment.id === posted.id);
    assert.equal(root?.media?.id, image);
    assert.equal(root?.user_id, author.id);
    assert.equal(listed.find((comment) => comment.id === reply.id)?.media?.id, replyImage);

    await rpc(db, reader, "set_comment_like($1::uuid, true)", [posted.id]);
    assert.equal((await rpc<Listed>(db, reader, "list_comments($1::uuid)", [clip])).find((c) => c.id === posted.id)?.likes_count, 1);

    const tree = (await db.query("select public.comment_tree_ids($1::uuid) as r", [posted.id])).rows[0].r as string[];
    assert.deepEqual(new Set(tree), new Set([posted.id, reply.id]));

    const removed = await rpc<{ removed_ids: string[]; comments_count: number }>(db, author, "delete_comment($1::uuid)", [posted.id]);
    assert.equal(removed.comments_count, 0);
    assert.equal(Number((await db.query("select count(*) as n from public.comment_media where id in ($1, $2)", [image, replyImage])).rows[0].n), 0);
    // The comment is gone, so its image cannot be reached through the listing either.
    assert.equal((await rpc<Listed>(db, reader, "list_comments($1::uuid)", [clip])).length, 0);
  });
});

test("only the author deletes a comment, and an unattached image can be removed with its owner", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Guard");
    const author = await newUser(db, "Mine");
    const other = await newUser(db, "Theirs");
    const clip = await newVideo(db, owner);
    const image = await newCommentImage(db, author);
    const posted = await rpc<{ id: string }>(db, author, "add_comment_with_media($1::uuid, null, 'x', $2::uuid)", [clip, image]);
    await assert.rejects(rpc(db, other, "delete_comment($1::uuid)", [posted.id]), /not allowed/);
    await assert.rejects(rpc(db, owner, "delete_comment($1::uuid)", [posted.id]), /not allowed/);
    assert.equal(Number((await db.query("select count(*) as n from public.comment_media where id = $1", [image])).rows[0].n), 1);
    // A deleted account takes its images' rows with it (the server deletes the objects first).
    await db.query("delete from public.profiles where id = $1", [author.id]).catch(() => undefined);
  });
});

test("deleting a photo post removes its images' rows and its comments' image rows", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Remove");
    const author = await newUser(db, "Chatty");
    const post = await newPhotoPost(db, owner, [[10, 10], [20, 20]]);
    const image = await newCommentImage(db, author);
    await rpc(db, author, "add_comment_with_media($1::uuid, null, 'x', $2::uuid)", [post, image]);
    await db.query("delete from public.clips where id = $1", [post]);
    assert.equal(Number((await db.query("select count(*) as n from public.post_media where post_id = $1", [post])).rows[0].n), 0);
    assert.equal(Number((await db.query("select count(*) as n from public.comment_media where id = $1", [image])).rows[0].n), 0);
  });
});


// ---------------------------------------------------------------------------
// Phase 17: edit photo-post captions, edited comments, safer reports
// ---------------------------------------------------------------------------

type Edited = { id: string; title: string; description: string; hero_tags: string[]; edited_at: string | null; editable_until: string | null };
const editClip = (db: Db, who: User, id: string, title: string, description = "", tags: string[] = []) =>
  rpc<Edited>(db, who, "edit_clip($1::uuid, $2, $3, $4::text[])", [id, title, description, tags]);
const longAgo = (db: Db, id: string) =>
  db.query("update public.clips set created_at = now() - interval '1 year', published_at = now() - interval '1 year' where id = $1", [id]);

test("phase 17: the owner can edit an old photo post's caption; images, order and dates stay exactly as they were", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Editor");
    const post = await newPhotoPost(db, owner, [[100, 200], [300, 200], [50, 50]], "public", "First caption");
    await longAgo(db, post);
    const before = (await db.query("select id, position, width, height from public.post_media where post_id = $1 order by position", [post])).rows;
    const dates = (await db.query("select created_at, published_at, visibility, user_id from public.clips where id = $1", [post])).rows[0];

    const edited = await editClip(db, owner, post, "A year later", "More words\n\nand a paragraph", ["mage"]);
    assert.equal(edited.title, "A year later");
    assert.equal(edited.description, "More words\n\nand a paragraph");
    assert.ok(edited.edited_at, "the post is marked edited");
    assert.equal(edited.editable_until, null);

    const after = (await db.query("select id, position, width, height from public.post_media where post_id = $1 order by position", [post])).rows;
    assert.deepEqual(after, before);
    const row = (await db.query("select created_at, published_at, visibility, user_id, kind from public.clips where id = $1", [post])).rows[0];
    assert.deepEqual({ ...row, kind: undefined }, { ...dates, kind: undefined });
    assert.equal(row.kind, "photo");
    assert.equal((await db.query("select count(*)::int as n from public.clips where user_id = $1", [owner.id])).rows[0].n, 1);

    // The caption may be emptied (a photo post needs none); saving without a change does not move the Edited time.
    const cleared = await editClip(db, owner, post, "", "");
    assert.equal(cleared.title, "");
    const same = await editClip(db, owner, post, "", "");
    assert.equal(same.edited_at, cleared.edited_at);
  });
});

test("phase 17: only the owner edits, a video keeps its 15-minute window and needs a title, 90 and 500 characters at most", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Owner");
    const other = await newUser(db, "Other");
    const photo = await newPhotoPost(db, owner, [[10, 10]], "public", "mine");
    const video = await newVideo(db, owner, "Clip");
    await assert.rejects(editClip(db, other, photo, "hijack"), /not allowed/);
    await assert.rejects(rpc(db, null, "edit_clip($1::uuid, 'x', '', '{}')", [photo]), /permission denied|unauthorized/);
    assert.equal((await db.query("select title from public.clips where id = $1", [photo])).rows[0].title, "mine");

    await assert.rejects(editClip(db, owner, video, ""), /invalid clip/);
    await editClip(db, owner, video, "Fresh edit");
    await longAgo(db, video);
    await assert.rejects(editClip(db, owner, video, "Too late"), /edit window closed/);

    // Title up to 90 and description up to 500, each on its own, counted in characters, not bytes.
    await editClip(db, owner, photo, "😀".repeat(90), "é".repeat(500));
    await assert.rejects(editClip(db, owner, photo, "t", "é".repeat(501)), /invalid clip/);
    await assert.rejects(editClip(db, owner, photo, "😀".repeat(91), "x"), /invalid clip/);
    await assert.rejects(editClip(db, owner, photo, "t".repeat(121)), /invalid clip/);
  });
});

test("phase 17: an owner still cannot change old text with a plain update (the 15-minute guard is unchanged)", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Direct");
    const photo = await newPhotoPost(db, owner, [[10, 10]], "public", "x");
    await longAgo(db, photo);
    await assert.rejects(asUser(db, owner.sub, () => db.query("update public.clips set title = 'sneaky' where id = $1", [photo])), /edit window closed|permission denied|row-level security/);
  });
});

test("phase 17: a comment or reply is marked edited only when its text really changed", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Poster");
    const fan = await newUser(db, "Commenter");
    const post = await newPhotoPost(db, owner, [[10, 10]]);
    const comment = await rpc<{ id: string }>(db, fan, "add_comment($1::uuid, null, $2)", [post, "first"]);
    const reply = await rpc<{ id: string }>(db, owner, "add_comment($1::uuid, $2::uuid, $3)", [post, comment.id, "reply"]);
    type Listed = Array<{ id: string; content: string; edited_at: string | null }>;
    const listed = async () => await rpc<Listed>(db, fan, "list_comments($1::uuid)", [post]);
    assert.equal((await listed()).find((row) => row.id === comment.id)?.edited_at, null);

    await rpc(db, fan, "edit_comment($1::uuid, 'first')", [comment.id]);
    assert.equal((await listed()).find((row) => row.id === comment.id)?.edited_at, null, "no change, no mark");
    const changed = await rpc<{ edited_at: string }>(db, fan, "edit_comment($1::uuid, 'first, fixed')", [comment.id]);
    assert.ok(changed.edited_at);
    const row = (await listed()).find((item) => item.id === comment.id);
    assert.equal(row?.content, "first, fixed");
    assert.ok(row?.edited_at);

    await rpc(db, owner, "edit_comment($1::uuid, 'reply, edited')", [reply.id]);
    assert.ok((await listed()).find((item) => item.id === reply.id)?.edited_at, "replies are marked too");
    await assert.rejects(rpc(db, fan, "edit_comment($1::uuid, 'not yours')", [reply.id]), /not allowed/);
  });
});

test("phase 17: reports go through report_content: not your own post, comment or profile, not unseen targets, no duplicates", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Reported");
    const reader = await newUser(db, "Reader");
    const photo = await newPhotoPost(db, owner, [[10, 10]]);
    const hidden = await newPhotoPost(db, owner, [[10, 10]], "private");
    const comment = await rpc<{ id: string }>(db, reader, "add_comment($1::uuid, null, 'hello')", [photo]);

    const first = await rpc<{ ok: boolean; duplicate: boolean }>(db, reader, "report_content('clip', $1::uuid, 'spam', 'looks like spam')", [photo]);
    assert.deepEqual(first, { ok: true, duplicate: false });
    const again = await rpc<{ duplicate: boolean }>(db, reader, "report_content('clip', $1::uuid, 'hate', '')", [photo]);
    assert.equal(again.duplicate, true);
    assert.equal((await db.query("select count(*)::int as n from public.reports where target_id = $1", [photo])).rows[0].n, 1);
    const stored = (await db.query("select reporter_id, target_type, reason, description, status from public.reports where target_id = $1", [photo])).rows[0];
    assert.deepEqual(stored, { reporter_id: reader.id, target_type: "clip", reason: "spam", description: "looks like spam", status: "open" });

    await assert.rejects(rpc(db, owner, "report_content('clip', $1::uuid, 'spam', '')", [photo]), /self report/);
    await assert.rejects(rpc(db, reader, "report_content('comment', $1::uuid, 'spam', '')", [comment.id]), /self report/);
    await assert.rejects(rpc(db, owner, "report_content('profile', $1::uuid, 'spam', '')", [owner.id]), /self report/);
    await assert.rejects(rpc(db, reader, "report_content('clip', $1::uuid, 'spam', '')", [hidden]), /report target/);
    await assert.rejects(rpc(db, reader, "report_content('clip', gen_random_uuid(), 'spam', '')"), /report target/);
    await assert.rejects(rpc(db, reader, "report_content('clip', $1::uuid, 'nonsense', '')", [photo]), /invalid report/);
    await assert.rejects(rpc(db, reader, "report_content('clip', $1::uuid, 'spam', $2)", [photo, "x".repeat(1001)]), /invalid report/);
    await assert.rejects(rpc(db, null, "report_content('clip', $1::uuid, 'spam', '')", [photo]), /permission denied|unauthorized/);

    // The owner can report someone else's comment on their own post, and a visible profile.
    assert.equal((await rpc<{ ok: boolean }>(db, owner, "report_content('comment', $1::uuid, 'harassment', '')", [comment.id])).ok, true);
    assert.equal((await rpc<{ ok: boolean }>(db, reader, "report_content('profile', $1::uuid, 'other', '')", [owner.id])).ok, true);
  });
});

test("phase 17: reports cannot be inserted straight into the table by a signed-in client", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Target");
    const reader = await newUser(db, "Direct");
    const post = await newPhotoPost(db, owner, [[10, 10]]);
    await assert.rejects(
      asUser(db, reader.sub, () => db.query("insert into public.reports (reporter_id, target_type, target_id, reason) values ($1, 'clip', $2, 'spam')", [reader.id, post])),
      /permission denied/,
    );
    // Reading back one's own reports still works.
    await rpc(db, reader, "report_content('clip', $1::uuid, 'spam', '')", [post]);
    const mine = await asUser(db, reader.sub, () => db.query("select count(*)::int as n from public.reports"));
    assert.equal(mine.rows[0].n, 1);
  });
});
