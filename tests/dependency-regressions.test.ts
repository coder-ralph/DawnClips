import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/**
 * Guards for two upstream bugs that only show up in production, never in `next dev`, so nothing else would catch a
 * dependency change that brings them back.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const json = (path: string) => JSON.parse(read(path)) as { version?: string; dependencies?: Record<string, string> };

const parse = (version: string) => {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  assert.ok(match, `not a version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])] as const;
};
/** Positive when a is newer than b. */
const compare = (a: string, b: string) => {
  const [x, y] = [parse(a), parse(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

test("Next.js is 16.5.0 or newer: 16.4.x re-requests the @modal/[...catchAll] segment in a loop", () => {
  // Next 16.4.5 and 16.4.6 start a continuous `?_rsc=` prefetch loop (1000+ requests in 5s) after a soft navigation to a
  // URL that a visible <Link> also points at (a hero chip on /explore?q=…, the author link on a profile), whenever a
  // parallel slot has a [...catchAll] page, which (main)/@modal does. Fixed in 16.5.0.
  const declared = json("package.json").dependencies?.next;
  assert.ok(declared, "next is a dependency");
  assert.ok(compare(declared, "16.5.0") >= 0, `package.json asks for next ${declared}`);
  assert.ok(compare(json("node_modules/next/package.json").version ?? "0.0.0", "16.5.0") >= 0, "installed next is older than 16.5.0");
});

test("the @modal slot still has the catch-all that closes the viewer, so the Next.js floor above is still the guard", () => {
  // If this page is ever removed the loop cannot happen and the pin may be relaxed; until then it must not be.
  assert.match(read("app/(main)/@modal/[...catchAll]/page.tsx"), /export default/);
});

test("@clerk/nextjs does not rename the shared provider at module load (7.9.24 – 7.10.x broke PPR resume)", () => {
  // 7.9.24 moved `ReactClerkProvider.displayName = "ReactClerkProvider"` from inside the Pages Router render function to
  // module scope. ReactClerkProvider is the same object the App Router provider renders, so its name then depended on
  // whether that module had been loaded in the process. The prerender (build worker) recorded one name and a cold
  // function resuming the shell saw the other: "Expected the resume to render <ReactClerkProvider> in this slot but
  // instead it rendered <ClerkProvider>", and the route fell back to client rendering. Removed in 7.11.0 (clerk/javascript#10961).
  const declared = json("package.json").dependencies?.["@clerk/nextjs"];
  assert.ok(declared, "@clerk/nextjs is a dependency");
  assert.ok(compare(declared, "7.11.0") >= 0, `package.json asks for @clerk/nextjs ${declared}`);
  assert.ok(compare(json("node_modules/@clerk/nextjs/package.json").version ?? "0.0.0", "7.11.0") >= 0, "installed @clerk/nextjs is older than 7.11.0");

  const pagesProvider = read("node_modules/@clerk/nextjs/dist/esm/pages/ClerkProvider.js");
  assert.doesNotMatch(pagesProvider, /^\s*ReactClerkProvider\.displayName\s*=/m, "the provider is renamed as a module side effect");
});

test("ClerkProvider stays plain in the root layout (no `dynamic`, no extra Suspense that would change the shell's slots)", () => {
  const layout = read("app/layout.tsx");
  assert.match(layout, /<ClerkProvider\b/);
  assert.doesNotMatch(layout, /<ClerkProvider[^>]*\bdynamic\b/, "<ClerkProvider dynamic> needs a Suspense boundary of its own and should not wrap the whole app");
});
