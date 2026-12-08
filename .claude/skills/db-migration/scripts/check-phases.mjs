#!/usr/bin/env node
// Read-only lint for DawnClips SQL phases. Part of the db-migration skill.
// Usage (from the repo root): node .claude/skills/db-migration/scripts/check-phases.mjs [--root <dir>]
// Reads supabase/*.sql and README.md and prints findings. It never writes files and never runs SQL.
// Exit code: 0 = no problems, 1 = problems found.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const rootIndex = process.argv.indexOf("--root");
const root = resolve(rootIndex > -1 ? process.argv[rootIndex + 1] : ".");
const sqlDir = join(root, "supabase");
const read = (path) => readFileSync(path, "utf8");
const problems = [];
const notes = [];
const fail = (message) => problems.push(message);

if (!existsSync(join(sqlDir, "schema.sql"))) {
  console.error(`No supabase/schema.sql under ${root}. Run this from the repository root.`);
  process.exit(1);
}

const schema = read(join(sqlDir, "schema.sql"));
const phases = readdirSync(sqlDir)
  .map((name) => /^schema-phase(\d+)\.sql$/.exec(name))
  .filter(Boolean)
  .map((match) => ({ n: Number(match[1]), file: match[0] }))
  .sort((a, b) => a.n - b.n);
const newest = phases.at(-1);
if (!newest) {
  console.error("No supabase/schema-phaseN.sql files found.");
  process.exit(1);
}

// Phase numbers are consecutive.
for (let i = 1; i < phases.length; i += 1) {
  if (phases[i].n !== phases[i - 1].n + 1) fail(`Phase numbers skip from ${phases[i - 1].n} to ${phases[i].n}.`);
}

// Phase 2 is an old delta already folded into schema.sql's body; phases 3 and later are appended verbatim.
for (const phase of phases.filter((p) => p.n >= 3)) {
  const sql = read(join(sqlDir, phase.file));
  if (!schema.includes(sql.trimEnd())) fail(`${phase.file} is not contained verbatim in schema.sql (append it unchanged).`);
}
const newestSql = read(join(sqlDir, newest.file));
if (!schema.trimEnd().endsWith(newestSql.trimEnd())) fail(`${newest.file} is not the end of schema.sql.`);
if (!/run after schema-phase\d+\.sql/i.test(newestSql.slice(0, 1500))) fail(`${newest.file}: header should say "Run after schema-phase<N-1>.sql".`);
if (!/before deploying/i.test(newestSql.slice(0, 1500))) fail(`${newest.file}: header should say it is run BEFORE deploying.`);
if (!/safe to run (more than once|again)|re-?run/i.test(newestSql.slice(0, 1500))) fail(`${newest.file}: header should say it is safe to run more than once.`);

// Whole-schema lints (comments stripped). A newest phase that is not appended yet is linted too.
const lintText = schema.includes(newestSql.trimEnd()) ? schema : `${schema}\n${newestSql}`;
const code = lintText.replace(/--.*$/gm, "");
const signatures = new Map();
for (const match of code.matchAll(/create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(([^)]*)\)/gi)) {
  const types = match[2].split(",").map((arg) => arg.trim().split(/\s+/).slice(1).join(" ").toLowerCase()).join(",");
  if (!signatures.has(match[1])) signatures.set(match[1], new Set());
  signatures.get(match[1]).add(types);
}
for (const [name, set] of signatures) if (set.size > 1) fail(`public.${name} has more than one signature (${[...set].map((s) => `(${s})`).join(", ")}). Do not add overloads.`);
if (/auth\.uid\(\)/.test(code)) fail("auth.uid() is used; Clerk tokens need auth.jwt()->>'sub'.");

// Every security definer function sets search_path.
for (const match of code.matchAll(/create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)[\s\S]*?\$(\w*)\$[\s\S]*?\$\2\$/gi)) {
  const header = match[0].slice(0, match[0].search(/\$(\w*)\$/));
  if (/security\s+definer/i.test(header) && !/set\s+search_path/i.test(header)) fail(`public.${match[1]} is security definer without set search_path.`);
}

// New functions in the newest phase must be revoked from public/anon.
for (const match of newestSql.replace(/--.*$/gm, "").matchAll(/create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)/gi)) {
  const name = match[1];
  if (!new RegExp(`revoke\\s+all\\s+on\\s+function\\s+public\\.${name}\\b[^;]*from[^;]*\\bpublic\\b`, "i").test(newestSql)) {
    fail(`${newest.file}: public.${name} has no "revoke all ... from public, anon" line.`);
  }
}

// README names the newest phase.
const readmePath = join(root, "README.md");
if (existsSync(readmePath)) {
  const found = /the newest is `schema-phase(\d+)\.sql`/.exec(read(readmePath));
  if (!found) notes.push('README.md: could not find "the newest is `schema-phaseN.sql`".');
  else if (Number(found[1]) !== newest.n) fail(`README.md says the newest phase is ${found[1]}, but ${newest.file} exists.`);
}

console.log(`Checked ${phases.length} phase files (newest: ${newest.file}) against schema.sql.`);
for (const note of notes) console.log(`note: ${note}`);
if (problems.length === 0) {
  console.log("OK: no problems found. (This lint does not run the SQL; run the PGlite tests too.)");
} else {
  for (const problem of problems) console.log(`PROBLEM: ${problem}`);
  process.exit(1);
}
