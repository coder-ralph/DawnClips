import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { siteConfig } from "../config/site";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the Terms and the Privacy Policy each have their own revision date", () => {
  assert.equal(siteConfig.termsUpdated, "December 13, 2026");
  assert.equal(siteConfig.privacyUpdated, "November 14, 2026");
});

test("each legal page passes its own date to the shared frame, and the frame shows what it is given", () => {
  assert.match(read("app/(marketing)/terms/page.tsx"), /updated=\{siteConfig\.termsUpdated\}/);
  assert.match(read("app/(marketing)/privacy/page.tsx"), /updated=\{siteConfig\.privacyUpdated\}/);
  const frame = read("components/marketing/legal-page.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(frame, /Last updated \{updated\}/);
  assert.doesNotMatch(frame, /siteConfig\.\w*Updated/, "the frame never reads a date from siteConfig itself");
});

test("the single shared legalUpdated date is gone from the code and the docs", () => {
  for (const file of [
    "config/site.ts",
    "components/marketing/legal-page.tsx",
    "app/(marketing)/terms/page.tsx",
    "app/(marketing)/privacy/page.tsx",
    "docs/legal-review.md",
    "tests/info-support.test.ts",
  ]) {
    assert.doesNotMatch(read(file), /legalUpdated/, file);
  }
  assert.ok(!("legalUpdated" in siteConfig));
});
