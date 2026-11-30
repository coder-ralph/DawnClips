import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

/**
 * Phase 22 on a real Postgres engine (PGlite) running the actual supabase/schema.sql: tags keep the capitalisation and
 * spacing they were written with, edit_clip accepts and rejects the right tags, tags that differ only by case are one tag
 * when related clips, trending, explore search and the explore filter match them, and the one-time rewrite of old tags.
 * Skipped when PGlite is missing:  npm i --no-save @electric-sql/pglite
 */

type Db = {
  exec: (sql: string) => Promise<unknown>;
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  close: () => Promise<void>;
};

const schemaUrl = new URL("../supabase/schema.sql", import.meta.url);
const phase22Url = new URL("../supabase/schema-phase22.sql", import.meta.url);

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

async function newClip(db: Db, owner: User, tags: string[], options: { kind?: "video" | "photo"; ageDays?: number } = {}) {
  const kind = options.kind ?? "video";
  const { rows } = await db.query(
    "insert into public.clips (user_id, title, description, status, visibility, kind, hero_tags, created_at) values ($1, 'Clip', '', 'published', 'public', $2, $3, now() - ($4 || ' days')::interval) returning id",
    [owner.id, kind, tags, String(options.ageDays ?? 0)],
  );
  const id = rows[0].id as string;
  if (kind === "photo") {
    await db.query("insert into public.post_media (post_id, position, mime_type, file_size, width, height) values ($1, 0, 'image/webp', 1000, 10, 10)", [id]);
  }
  await db.query("insert into public.profile_settings (profile_id) values ($1) on conflict do nothing", [owner.id]);
  return id;
}

type Edited = { hero_tags: string[] };
const editTags = (db: Db, who: User, clip: string, tags: string[]) =>
  rpc<Edited>(db, who, "edit_clip($1, 'Clip', '', $2)", [clip, tags]);

const tagsOf = async (db: Db, clip: string) => {
  const { rows } = await db.query("select hero_tags, hero_tag_keys from public.clips where id = $1", [clip]);
  return rows[0] as { hero_tags: string[]; hero_tag_keys: string[] };
};

test("phase 22 is the end of schema.sql and holds only what the tag change needs", () => {
  const schema = readFileSync(schemaUrl, "utf8");
  const phase = readFileSync(phase22Url, "utf8");
  assert.ok(schema.trimEnd().endsWith(phase.trimEnd()), "schema.sql must end with schema-phase22.sql as written");
  const names = [...phase.matchAll(/create or replace function public\.(\w+)/g)].map((match) => match[1]);
  assert.deepEqual(names, ["tag_keys", "related_clips", "trending_sidebar", "explore_search", "search_explore", "edit_clip"]);
  assert.doesNotMatch(phase, /drop table|drop column|truncate|delete from/i);
});

test("every hero id the one-time rewrite leaves alone is a hero id of the app, and the other way round", () => {
  const phase = readFileSync(phase22Url, "utf8");
  const listed = [...phase.slice(phase.indexOf("array["), phase.indexOf("]) then x.t")).matchAll(/'([a-z0-9-]+)'/g)].map((match) => match[1]);
  const heroes = readFileSync(new URL("../lib/heroes.ts", import.meta.url), "utf8");
  const ids = [...heroes.matchAll(/\{ id: "([^"]+)", name:/g)].map((match) => match[1]);
  assert.ok(ids.length > 100);
  assert.deepEqual([...listed].sort(), [...ids].sort());
});

test("edit_clip keeps tags exactly as written, in any capitalisation, with spaces and hyphens", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Tagger");
    const clip = await newClip(db, owner, []);
    const written = ["flawlesstaking", "FlawlessTanking", "LateNightGrind", "MLBBMemories", "MANIAC"];
    assert.deepEqual((await editTags(db, owner, clip, written)).hero_tags, written);
    assert.deepEqual(await tagsOf(db, clip), { hero_tags: written, hero_tag_keys: written.map((tag) => tag.toLowerCase()) });
    const more = ["fanart", "FanArt-Fans", "Dawn Clips Update", "Dawn-Clips-Update", "SAVAGE"];
    assert.deepEqual((await editTags(db, owner, clip, more)).hero_tags, more, "spaces and hyphens stay where they were typed");
    assert.deepEqual((await editTags(db, owner, clip, ["terizla", "lapu-lapu", "TripleKill"])).hero_tags, ["terizla", "lapu-lapu", "TripleKill"], "hero ids and custom tags mix");
    assert.deepEqual((await editTags(db, owner, clip, ["a", "4K Clutch", "x".repeat(40)])).hero_tags, ["a", "4K Clutch", "x".repeat(40)]);
    // Changing only the capitalisation is a real edit.
    await editTags(db, owner, clip, ["mlbbmemories"]);
    assert.deepEqual((await editTags(db, owner, clip, ["MLBBMemories"])).hero_tags, ["MLBBMemories"]);
  });
});

test("edit_clip refuses tags that differ only by capitalisation, and tags with characters it does not keep", async (t) => {
  await withDb(t, async (db) => {
    const owner = await newUser(db, "Strict");
    const clip = await newClip(db, owner, ["Keep"]);
    for (const bad of [["FanArt", "fanart"], ["MANIAC", "maniac", "x"], ["a_b"], ["a!"], ["#tag"], ["-a"], ["a-"], [" a"], ["a "], ["a  b"], ["x".repeat(41)], [""], ["é"], ["a", "b", "c", "d", "e", "f"]]) {
      await assert.rejects(editTags(db, owner, clip, bad), /invalid clip/, JSON.stringify(bad));
    }
    assert.deepEqual((await tagsOf(db, clip)).hero_tags, ["Keep"], "a refused edit changes nothing");
  });
});

test("related clips: the same tag in another capitalisation still relates", async (t) => {
  await withDb(t, async (db) => {
    const a = await newUser(db, "Rel");
    const b = await newUser(db, "Rel");
    const source = await newClip(db, a, ["RelatedArt"]);
    const other = await newClip(db, b, ["Unrelated"], { ageDays: 0 });
    const same = await newClip(db, b, ["relatedart"], { ageDays: 3 });
    const related = await rpc<Array<{ id: string }>>(db, null, "related_clips($1, 6)", [source]);
    const ids = related.map((row) => row.id);
    assert.ok(ids.indexOf(same) !== -1 && ids.indexOf(other) !== -1);
    assert.ok(ids.indexOf(same) < ids.indexOf(other), "the clip with the same tag comes first even though it is older");
  });
});

test("trending and the explore tag list count one tag once, whatever the capitalisation, and show the commonest spelling", async (t) => {
  await withDb(t, async (db) => {
    const user = await newUser(db, "Trend");
    await newClip(db, user, ["TrendMemories"]);
    await newClip(db, user, ["trendmemories"]);
    await newClip(db, user, ["TrendMemories"]);
    const sidebar = await rpc<{ heroes: Array<{ hero_id: string; clip_count: number }> }>(db, null, "trending_sidebar()");
    const mine = sidebar.heroes.filter((row) => row.hero_id.toLowerCase() === "trendmemories");
    assert.deepEqual(mine, [{ hero_id: "TrendMemories", clip_count: 3 }]);
    const list = await rpc<Array<{ hero_id: string; clip_count: number }>>(db, null, "search_explore(null, null, 'heroes', 24)");
    assert.deepEqual(list.filter((row) => row.hero_id.toLowerCase() === "trendmemories"), [{ hero_id: "TrendMemories", clip_count: 3 }]);
    const filtered = await rpc<Array<{ hero_id: string }>>(db, null, "search_explore(null, 'TRENDMEMORIES', 'heroes', 24)");
    assert.deepEqual(filtered.map((row) => row.hero_id), ["TrendMemories"], "the filter ignores capitalisation too");
  });
});

test("explore: the hero filter and the search box find a tag whatever its capitalisation, spacing or hyphens", async (t) => {
  await withDb(t, async (db) => {
    const user = await newUser(db, "Finder");
    const upper = await newClip(db, user, ["FilterArt"]);
    const lower = await newClip(db, user, ["filterart"]);
    const spaced = await newClip(db, user, ["Quiet Clips Update"]);
    const hyphen = await newClip(db, user, ["Quiet-Clips-Update"]);
    const word = await newClip(db, user, ["QuietClipsUpdate"]);
    const none = await newClip(db, user, ["Nothing"]);
    const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id).sort();
    const byHero = await rpc<Array<{ id: string }>>(db, null, "search_explore(null, 'filterart', 'clips', 24)");
    assert.deepEqual(ids(byHero), [lower, upper].sort(), "FilterArt and filterart are one tag for the filter");
    const byTags = await rpc<{ clips: Array<{ id: string }> }>(db, null, "explore_search(null, $1, 18)", [["filterart"]]);
    assert.deepEqual(ids(byTags.clips).filter((id) => [upper, lower].includes(id)), [lower, upper].sort());
    assert.ok(byTags.clips.findIndex((row) => row.id === none) === -1 || byTags.clips.findIndex((row) => row.id === none) > 1, "matching tags first");
    for (const query of ["quiet clips update", "QuietClipsUpdate", "Quiet-Clips", "quietclips"]) {
      const found = await rpc<{ clips: Array<{ id: string }> }>(db, null, "explore_search($1, null, 18)", [query]);
      assert.deepEqual(ids(found.clips).filter((id) => [spaced, hyphen, word].includes(id)), [spaced, hyphen, word].sort(), query);
      assert.ok(!found.clips.some((row) => row.id === none), query);
    }
  });
});

test("the one-time rewrite shows old tags as they were shown, leaves hero ids alone, and never runs twice", async (t) => {
  await withDb(t, async (db) => {
    const user = await newUser(db, "Legacy");
    // Put the database back in the state it was in before this phase: slugs, no keys column.
    await db.exec("drop index if exists public.clips_hero_tag_keys_gin; alter table public.clips drop column hero_tag_keys;");
    const { rows } = await db.query(
      "insert into public.clips (user_id, title, status, visibility, kind, hero_tags) values ($1, 'Old', 'published', 'public', 'video', $2) returning id",
      [user.id, ["exp-lane", "terizla", "lapu-lapu", "fanart", "4k-clutch", "yu-zhong"]],
    );
    const old = rows[0].id as string;
    await db.exec(readFileSync(phase22Url, "utf8"));
    const first = await tagsOf(db, old);
    assert.deepEqual(first.hero_tags, ["Exp Lane", "terizla", "lapu-lapu", "Fanart", "4k Clutch", "yu-zhong"]);
    assert.deepEqual(first.hero_tag_keys, ["exp lane", "terizla", "lapu-lapu", "fanart", "4k clutch", "yu-zhong"]);
    // New tags written after that stay exactly as written, even when phase 22 is run again.
    const fresh = await newClip(db, user, ["fanart", "late-night-grind"]);
    await db.exec(readFileSync(phase22Url, "utf8"));
    await db.exec(readFileSync(phase22Url, "utf8"));
    assert.deepEqual((await tagsOf(db, fresh)).hero_tags, ["fanart", "late-night-grind"]);
    assert.deepEqual((await tagsOf(db, old)).hero_tags, first.hero_tags);
  });
});
