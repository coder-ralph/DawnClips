import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { siteConfig } from "../config/site";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("the support link is the Ko-fi page, defined once", () => {
  assert.equal(siteConfig.supportUrl, "https://ko-fi.com/coderralph");
  for (const file of ["components/layout/app-shell.tsx", "components/marketing/site-footer.tsx"]) {
    assert.doesNotMatch(read(file), /ko-fi\.com/, `${file} reads the URL from siteConfig`);
  }
});

test("the More menu lists About, Privacy, Terms, Support, and Support opens a new tab", () => {
  const shell = strip(read("components/layout/app-shell.tsx"));
  const labels = [...shell.matchAll(/hover:text-foreground">(About|Privacy|Terms|Support)<\/(?:Link|a)>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["About", "Privacy", "Terms", "Support"]);
  assert.match(
    shell,
    /<a href=\{siteConfig\.supportUrl\} target="_blank" rel="noopener noreferrer"[^>]*>Support<\/a>/,
  );
});

test("the About footer's Legal column ends with Support DawnClips, opening a new tab", () => {
  const footer = strip(read("components/marketing/site-footer.tsx"));
  const legal = footer.match(/const legalLinks[^=]*=\s*\[([\s\S]*?)\];/);
  assert.ok(legal, "legalLinks exists");
  const labels = [...legal[1].matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Privacy Policy", "Terms of Service", "Support DawnClips"]);
  assert.match(legal[1], /href: siteConfig\.supportUrl, label: "Support DawnClips", external: true/);
  // External links are plain anchors with target="_blank" and rel noopener noreferrer, never a next/link.
  assert.match(footer, /link\.external \? \(\s*<a href=\{link\.href\} target="_blank" rel="noopener noreferrer"/);
});
