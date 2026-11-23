import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * "For you" and "Trending" pages on a real Postgres engine (PGlite) running the actual supabase/schema.sql. Their
 * score decays with the clip's age, and the page cursor carries the score the last clip had when the previous page
 * was read. Skipped when PGlite is missing:  npm i --no-save @electric-sql/pglite
 */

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
      await db.exec(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8").replace(/create extension if not exists pgcrypto;/g, ""));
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

type Cursor = { created_at: string; id: string; score: number | null };
type Page = { clips: Array<{ id: string }>; next_cursor: Cursor | null };

async function listFeed(db: Db, feed: string, cursor: Cursor | null, limit: number) {
  await db.exec("set role anon");
  try {
    const { rows } = await db.query("select public.list_feed($1, $2::timestamptz, $3::uuid, $4::numeric, $5) as r", [
      feed,
      cursor?.created_at ?? null,
      cursor?.id ?? null,
      cursor?.score ?? null,
      limit,
    ]);
    return rows[0].r as Page;
  } finally {
    await db.exec("reset role");
  }
}

async function seed(db: Db) {
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ('user_feedpages', 'Pages', 'feedpages') returning id");
  const owner = rows[0].id as string;
  const made: Record<string, string> = {};
  // [name, age in minutes, likes]: a very recent clip with a lot of attention, older ones with different amounts.
  const specs: Array<[string, number, number]> = [
    ["new", 1, 3],
    ["day", 360, 12],
    ["older", 700, 20],
    ["old", 900, 25],
    ["oldest", 1200, 30],
  ];
  for (const [name, age, likes] of specs) {
    const inserted = await db.query(
      "insert into public.clips (user_id, title, status, visibility, likes_count, created_at) values ($1, $2, 'published', 'public', $3, now() - ($4 || ' minutes')::interval) returning id",
      [owner, name, likes, String(age)],
    );
    made[name] = inserted.rows[0].id as string;
  }
  return made;
}

/**
 * Moving the clock forward makes every clip older by that much, as seen by anything that scores against now(). The
 * test cannot move the database clock, so it makes the clips older instead. A snapshot moment in a cursor does not
 * move with the clock, so the test leaves it where it was, relative to the clips: the clips and the snapshot move
 * together, which leaves the snapshot's view unchanged, as time passing does.
 */
async function letTimePass(db: Db, minutes: number, cursor: Cursor): Promise<Cursor> {
  await db.query("update public.clips set created_at = created_at - ($1 || ' minutes')::interval", [String(minutes)]);
  return { ...cursor, created_at: new Date(new Date(cursor.created_at).getTime() - minutes * 60_000).toISOString() };
}

for (const feed of ["foryou", "trending"]) {
  test(`${feed}: a clip already served is not served again when time passes between two pages`, async (t) => {
    const db = await openDb();
    if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
    await db.exec("delete from public.clips; delete from public.profiles");
    const made = await seed(db);
    const first = await listFeed(db, feed, null, 2);
    assert.ok(first.next_cursor, "there is a second page");
    const cursor = await letTimePass(db, 120, first.next_cursor);
    const second = await listFeed(db, feed, cursor, 2);
    const seen = [...first.clips, ...second.clips].map((clip) => clip.id);
    assert.equal(new Set(seen).size, seen.length, `no clip twice: ${seen.map((id) => Object.keys(made).find((k) => made[k] === id)).join(", ")}`);
  });
}

test("foryou: walking every page returns each clip once, even with time passing between pages", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  await db.exec("delete from public.clips; delete from public.profiles");
  const made = await seed(db);
  const seen: string[] = [];
  let cursor: Cursor | null = null;
  for (let page = 0; page < 10; page += 1) {
    const result: Page = await listFeed(db, "foryou", cursor, 2);
    seen.push(...result.clips.map((clip) => clip.id));
    if (!result.next_cursor) break;
    cursor = await letTimePass(db, 45, result.next_cursor);
  }
  assert.equal(seen.length, Object.keys(made).length);
  assert.deepEqual(new Set(seen), new Set(Object.values(made)), "every clip appears, none twice, none skipped");
});

test("foryou: a clip posted while someone scrolls joins on the next refresh, not in the middle of the scroll", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  await db.exec("delete from public.clips; delete from public.profiles");
  const made = await seed(db);
  const first = await listFeed(db, "foryou", null, 2);
  assert.ok(first.next_cursor);
  const owner = (await db.query("select id from public.profiles limit 1")).rows[0].id as string;
  const fresh = (await db.query("insert into public.clips (user_id, title, status, visibility, likes_count) values ($1, 'fresh', 'published', 'public', 50) returning id", [owner])).rows[0].id as string;
  const rest: string[] = [];
  let cursor: Cursor | null = first.next_cursor;
  while (cursor) {
    const page: Page = await listFeed(db, "foryou", cursor, 2);
    rest.push(...page.clips.map((clip) => clip.id));
    cursor = page.next_cursor;
  }
  assert.ok(!rest.includes(fresh), "the new clip is not slipped into a scroll that is already under way");
  assert.equal(new Set([...first.clips.map((c) => c.id), ...rest]).size, Object.keys(made).length);
  assert.ok((await listFeed(db, "foryou", null, 10)).clips.some((clip) => clip.id === fresh), "a refresh shows it");
});

test("foryou: a cursor made before this fix (a clip's own time, not a snapshot) still pages without hiding newer clips", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  await db.exec("delete from public.clips; delete from public.profiles");
  await seed(db);
  const first = await listFeed(db, "foryou", null, 2);
  assert.ok(first.next_cursor);
  const lastId = first.next_cursor.id;
  const clipTime = (await db.query("select created_at from public.clips where id = $1", [lastId])).rows[0].created_at as Date;
  const legacy: Cursor = { id: lastId, score: first.next_cursor.score, created_at: new Date(clipTime).toISOString() };
  const second = await listFeed(db, "foryou", legacy, 2);
  assert.ok(second.clips.length > 0, "the legacy cursor still returns the next clips");
});

test("foryou and trending: the cursor's score survives the trip through JSON, so no page starts with the last clip of the one before", async (t) => {
  const db = await openDb();
  if (!db) return t.skip("install @electric-sql/pglite to run the database tests");
  await db.exec("delete from public.clips; delete from public.profiles");
  const { rows } = await db.query("insert into public.profiles (clerk_user_id, display_name, username) values ('user_precise', 'Precise', 'precise') returning id");
  const owner = rows[0].id as string;
  // Twelve clips with awkward ages and counts: their exact scores have many more digits than a JSON number keeps.
  for (let n = 0; n < 12; n += 1) {
    await db.query(
      "insert into public.clips (user_id, title, status, visibility, likes_count, views_count, comments_count, created_at) values ($1, $2, 'published', 'public', $3, $4, $5, now() - ($6 || ' seconds')::interval)",
      [owner, `clip ${n}`, 3 + n * 7, 11 * n + 5, n % 4, String(317 + n * 1913)],
    );
  }
  for (const feed of ["foryou", "trending"]) {
    const seen: string[] = [];
    let cursor: Cursor | null = null;
    for (let page = 0; page < 20; page += 1) {
      const result: Page = await listFeed(db, feed, cursor, 3);
      seen.push(...result.clips.map((clip) => clip.id));
      cursor = result.next_cursor;
      if (!cursor) break;
    }
    assert.equal(seen.length, 12, `${feed}: every clip once`);
    assert.equal(new Set(seen).size, 12, `${feed}: none twice`);
  }
});
