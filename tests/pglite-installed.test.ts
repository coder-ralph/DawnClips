import assert from "node:assert/strict";
import test from "node:test";

/**
 * The database tests load PGlite dynamically and call `t.skip(...)` when it cannot be imported. A skipped test counts as
 * passed, so without PGlite `npm test` still exits 0 while about 113 database tests (RLS, grants, SQL functions) never
 * run. PGlite is a devDependency, so after `npm ci` it must be there: this test turns "missing or broken" into a failure.
 */

type Pglite = { query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>; close: () => Promise<void> };

test("PGlite is installed and starts, so the database tests run instead of skipping", async () => {
  const name = "@electric-sql/pglite";
  let mod: { PGlite: new () => Pglite };
  try {
    mod = (await import(name)) as { PGlite: new () => Pglite };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    assert.fail(`@electric-sql/pglite could not be imported (${reason}). It is a devDependency: run \`npm ci\`. Without it the database tests skip silently.`);
  }
  const db = new mod.PGlite();
  try {
    const { rows } = await db.query("select 1 as ok");
    assert.equal(rows[0]?.ok, 1);
  } finally {
    await db.close();
  }
});
