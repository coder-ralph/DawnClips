import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { siteConfig } from "../config/site";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("Settings has a More Information & Support section with About, Privacy, Terms and Support, in that order", () => {
  const source = strip(read("components/settings/info-support.tsx"));
  assert.match(source, /const TITLE = "More Information & Support"/);
  assert.match(source, /\{TITLE\}/);
  const labels = [...source.matchAll(/label="(About|Privacy|Terms|Support)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["About", "Privacy", "Terms", "Support"]);
  for (const href of ["/about", "/privacy", "/terms"]) assert.match(source, new RegExp(`<Link href="${href}"`));
});

test("Support is the personal Ko-fi link, from siteConfig, in a new tab", () => {
  const source = strip(read("components/settings/info-support.tsx"));
  assert.equal(siteConfig.supportUrl, "https://ko-fi.com/coderralph");
  assert.doesNotMatch(source, /ko-fi\.com/);
  assert.match(source, /<a href=\{siteConfig\.supportUrl\} target="_blank" rel="noopener noreferrer"/);
  assert.match(source, /Buy coderralph a coffee <span aria-hidden="true">☕<\/span>/);
  // A link that leaves the site says so to screen readers.
  assert.match(source, /\(opens in a new tab\)/);
});

test("the section is hidden where the sidebar's own About / Privacy / Terms / Support line shows, so no link repeats", () => {
  const source = strip(read("components/settings/info-support.tsx"));
  assert.match(source, /<section id="info-support"[^>]*className="[^"]*\bxl:hidden\b/);
  // The sidebar line is shown from xl up and is unchanged.
  const shell = strip(read("components/layout/app-shell.tsx"));
  assert.match(shell, /<p className="hidden items-center gap-3 px-3 text-\[11px\] text-muted xl:flex">/);
});

test("the Settings page renders it once per branch, above Delete account, and not as one of the eight section pills", () => {
  const page = strip(read("app/(main)/settings/page.tsx"));
  assert.equal((page.match(/<InfoSupport \/>/g) ?? []).length, 2);
  assert.ok(page.indexOf("<InfoSupport />", page.indexOf("function SettingsForms")) < page.indexOf("<DeleteAccount />"), "above Delete account");
  assert.doesNotMatch(strip(read("components/settings/settings-nav.tsx")), /info-support/);
});

test("the About footer keeps Support DawnClips in the Legal column", () => {
  const footer = strip(read("components/marketing/site-footer.tsx"));
  assert.match(footer, /href: siteConfig\.supportUrl, label: "Support DawnClips", external: true/);
});

test("the Terms explain that Ko-fi tips are voluntary and change nothing, and the legal date moves with them", () => {
  const terms = read("app/(marketing)/terms/page.tsx").replace(/\s+/g, " ");
  assert.match(terms, /tip the developer through Ko-fi\. Tips are entirely voluntary\./);
  assert.match(terms, /do not unlock features, privileges or paid access/);
  assert.match(terms, /no effect on your account access, your privileges or moderation decisions/);
  // Sits in "The service" (section 7), so no section is renumbered.
  assert.ok(terms.indexOf("Ko-fi") > terms.indexOf('id="service"') && terms.indexOf("Ko-fi") < terms.indexOf('id="liability"'));
  assert.equal(siteConfig.legalUpdated, "December 13, 2026");
});
