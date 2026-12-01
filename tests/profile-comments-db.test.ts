import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Phase 23 on a real Postgres engine (PGlite) running the actual supabase/schema.sql: the profile Comments tab gets each
 * comment's likes and replies (counted with the same rules as the comment list), the post or clip it is on, and a
 * thumbnail or cover, and it is limited to the newest 100. Who may see which comment is unchanged.
 * Skipped when PGlite is missing:  npm i --no-save @electric-sql/pglite
 */

type Db = {
  exec: (sql: string) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  close: () => Promise<void>;
};

const schemaUrl = new URL("../supabase/schema.sql", import.meta.url);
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
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ($1, $2, $3) returning id", [sub, name, username]);
  await db.query("insert into public.profile_settings (profile_id) values ($1) on conflict do nothing", [rows[0].id]);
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

async function newClip(db: Db, owner: User, options: { kind?: "video" | "photo"; visibility?: string; title?: string; description?: string; thumbnail?: string | null } = {}) {
  const kind = options.kind ?? "video";
  const { rows } = await db.query(
    "insert into public.clips (user_id, title, description, status, visibility, kind, thumbnail_url) values ($1, $2, $3, 'published', $4, $5, $6) returning id",
    [owner.id, options.title ?? "A clip", options.description ?? "", options.visibility ?? "public", kind, options.thumbnail ?? null],
  );
  const id = rows[0].id as string;
  if (kind === "photo") {
    await db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, 0, 'image/webp', 1000, 10, 10)", [id]);
  }
  return id;
}

async function comment(db: Db, who: User, clip: string, content: string, parent: string | null = null) {
  const { rows } = await db.query("insert into public.comments (user_id, clip_id, parent_id, content) values ($1, $2, $3, $4) returning id", [who.id, clip, parent, content]);
  return rows[0].id as string;
}

type Row = {
  id: string;
  clip_id: string;
  content: string;
  title: string;
  kind: string;
  likes_count: number;
  replies_count: number;
  clip_user_id: string;
  clip_username: string;
  clip_display_name: string;
  clip_description: string;
  clip_created_at: string;
  thumbnail_url: string | null;
  cover: { id: string; width: number; height: number; mime_type: string } | null;
};
const commentsOf = (db: Db, viewer: User | null, person: User) => rpc<Row[]>(db, viewer, "profile_activity($1::uuid, 'comments', 12)", [person.id]);

test("phase 23 is the end of schema.sql and changes only profile_activity", () => {
  const schema = readFileSync(schemaUrl, "utf8");
  const phase = readFileSync(phase23Url, "utf8");
  assert.ok(schema.trimEnd().endsWith(phase.trimEnd()), "schema.sql must end with schema-phase23.sql as written");
  const names = [...phase.matchAll(/create or replace function public\.(\w+)/g)].map((match) => match[1]);
  assert.deepEqual(names, ["profile_activity"]);
  assert.doesNotMatch(phase, /drop table|drop column|truncate|delete from|alter table|create table/i);
});

test("each comment comes with its likes, replies, the clip it is on and the clip's thumbnail", async (t) => {
  await withDb(t, async (db) => {
    const creator = await newUser(db, "Creator");
    const fan = await newUser(db, "Fan");
    const other = await newUser(db, "Other");
    const clip = await newClip(db, creator, { title: "Yeah", description: "A good team", thumbnail: "https://cdn.example/t.jpg" });
    const mine = await comment(db, fan, clip, "W teammates");
    await comment(db, other, clip, "agreed", mine);
    await comment(db, creator, clip, "thanks", mine);
    await db.query("insert into public.comment_likes (user_id, comment_id) values ($1, $3), ($2, $3)", [other.id, creator.id, mine]);

    const rows = await commentsOf(db, null, fan);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.id, mine);
    assert.equal(row.content, "W teammates");
    assert.equal(row.title, "Yeah");
    assert.equal(row.kind, "video");
    assert.equal(row.likes_count, 2);
    assert.equal(row.replies_count, 2);
    assert.equal(row.clip_user_id, creator.id);
    assert.equal(row.clip_username, creator.username);
    assert.equal(row.clip_display_name, "Creator");
    assert.equal(row.clip_description, "A good team");
    assert.ok(Number.isFinite(new Date(row.clip_created_at).getTime()));
    assert.equal(row.thumbnail_url, "https://cdn.example/t.jpg");
    assert.equal(row.cover, null);
  });
});

test("a photo post returns its first photo as the cover and no video thumbnail", async (t) => {
  await withDb(t, async (db) => {
    const creator = await newUser(db, "Poster");
    const fan = await newUser(db, "Viewer");
    const post = await newClip(db, creator, { kind: "photo", title: "Photos", thumbnail: "https://cdn.example/should-not-show.jpg" });
    await comment(db, fan, post, "nice");
    const [row] = await commentsOf(db, null, fan);
    assert.equal(row.kind, "photo");
    assert.equal(row.thumbnail_url, null);
    assert.ok(row.cover && row.cover.mime_type === "image/webp" && row.cover.width === 10 && row.cover.height === 10);
  });
});

test("replies are counted like the comment list does: not deleted, blocked or restricted ones", async (t) => {
  await withDb(t, async (db) => {
    const creator = await newUser(db, "Host");
    const fan = await newUser(db, "Writer");
    const kind = await newUser(db, "Kind");
    const gone = await newUser(db, "Gone");
    const blocked = await newUser(db, "Blocked");
    const restricted = await newUser(db, "Restricted");
    const hidden = await newUser(db, "Hidden");
    const clip = await newClip(db, creator);
    const mine = await comment(db, fan, clip, "first");
    await comment(db, kind, clip, "visible reply", mine);
    const deleted = await comment(db, gone, clip, "deleted reply", mine);
    await db.query("update public.comments set deleted_at = now() where id = $1", [deleted]);
    await comment(db, blocked, clip, "reply from someone the viewer blocked", mine);
    await comment(db, restricted, clip, "reply from someone the host restricted", mine);
    await comment(db, hidden, clip, "reply from someone who hides their comments", mine);
    await db.query("update public.profile_settings set show_comments = false where profile_id = $1", [hidden.id]);
    const watcher = await newUser(db, "Watcher");
    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [watcher.id, blocked.id]);
    await db.query("insert into public.profile_controls (owner_id, target_id, kind) values ($1, $2, 'restrict')", [creator.id, restricted.id]);

    // A signed-out visitor: blocks are personal, so the blocked author's reply counts; the restricted and hidden ones do not.
    assert.equal((await commentsOf(db, null, fan))[0].replies_count, 2);
    // The watcher blocked one author: that reply is gone as well.
    assert.equal((await commentsOf(db, watcher, fan))[0].replies_count, 1);
    // The clip's owner also sees what people hide from the public and the replies they restricted themselves.
    assert.equal((await commentsOf(db, creator, fan))[0].replies_count, 4);
  });
});

test("only the newest 100 comments come back, newest first", async (t) => {
  await withDb(t, async (db) => {
    const creator = await newUser(db, "Busy");
    const fan = await newUser(db, "Chatty");
    const clip = await newClip(db, creator);
    await db.query(
      "insert into public.comments (user_id, clip_id, content, created_at) select $1, $2, 'c' || g, now() - (g || ' minutes')::interval from generate_series(1, 105) g",
      [fan.id, clip],
    );
    const rows = await commentsOf(db, null, fan);
    assert.equal(rows.length, 100);
    assert.equal(rows[0].content, "c1");
    assert.equal(rows[99].content, "c100");
  });
});

test("who may see a comment is unchanged: private posts, hidden comment lists and blocks", async (t) => {
  await withDb(t, async (db) => {
    const creator = await newUser(db, "Owner");
    const fan = await newUser(db, "Person");
    const stranger = await newUser(db, "Stranger");
    const open = await newClip(db, creator, { title: "Open" });
    const closed = await newClip(db, creator, { title: "Closed", visibility: "private" });
    await comment(db, fan, open, "on the open one");
    await comment(db, fan, closed, "on the private one");

    assert.deepEqual((await commentsOf(db, stranger, fan)).map((row) => row.title), ["Open"]);
    // The clip's owner can open their private clip, so the comment on it shows to them.
    assert.deepEqual((await commentsOf(db, creator, fan)).map((row) => row.title).sort(), ["Closed", "Open"]);

    await db.query("update public.profile_settings set show_comments = false where profile_id = $1", [fan.id]);
    assert.deepEqual(await commentsOf(db, stranger, fan), []);
    assert.equal((await commentsOf(db, fan, fan)).length, 1, "a person always sees their own list (the open clip only: they do not own the private one)");

    await db.query("insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [creator.id, stranger.id]);
    await db.query("update public.profile_settings set show_comments = true where profile_id = $1", [fan.id]);
    assert.deepEqual((await commentsOf(db, stranger, fan)).map((row) => row.title), [], "a blocked viewer sees nothing from that owner's clips");
  });
});

test("phase 23 can be run again and keeps the other tabs working", async (t) => {
  await withDb(t, async (db) => {
    await db.exec(readFileSync(phase23Url, "utf8"));
    await db.exec(readFileSync(phase23Url, "utf8"));
    const creator = await newUser(db, "Again");
    const clip = await newClip(db, creator, { title: "Highlight" });
    await comment(db, creator, clip, "mine");
    const highlights = await rpc<Array<{ id: string; title: string }>>(db, null, "profile_activity($1::uuid, 'highlights', 12)", [creator.id]);
    assert.equal(highlights[0].title, "Highlight");
    assert.equal((await commentsOf(db, null, creator)).length, 1);
    await assert.rejects(() => rpc(db, null, "profile_activity($1::uuid, 'nonsense', 12)", [creator.id]));
  });
});
