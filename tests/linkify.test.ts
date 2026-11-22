import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hasLinks, linkify, type LinkSegment } from "../lib/linkify";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const joined = (segments: LinkSegment[]) => segments.map((segment) => segment.text).join("");
const kinds = (text: string) => linkify(text).map((segment) => segment.kind);
const only = (text: string) => linkify(text).filter((segment) => segment.kind !== "text")[0];

test("https, http and www addresses become links; the text around them is untouched", () => {
  const text = "Watch https://example.com/clip?id=1&t=2 now,\nand http://example.org/a#b or www.example.net/x!";
  const segments = linkify(text);
  assert.equal(joined(segments), text);
  const links = segments.filter((segment) => segment.kind === "link");
  assert.deepEqual(links.map((link) => link.text), ["https://example.com/clip?id=1&t=2", "http://example.org/a#b", "www.example.net/x"]);
  assert.equal((links[2] as { href: string }).href, "https://www.example.net/x");
  assert.ok(segments.at(-1)?.kind === "text" && segments.at(-1)?.text === "!");
});

test("sentence punctuation and unmatched brackets stay outside the link, balanced ones stay inside", () => {
  assert.equal(only("see https://example.com.")?.text, "https://example.com");
  assert.equal(only("(https://example.com)")?.text, "https://example.com");
  assert.equal(only("https://en.wikipedia.org/wiki/Foo_(bar)")?.text, "https://en.wikipedia.org/wiki/Foo_(bar)");
  assert.equal(only("so, https://example.com/a?b=1, and")?.text, "https://example.com/a?b=1");
  assert.equal(only('"https://example.com/x"')?.text, "https://example.com/x");
});

test("other schemes and plain words are never links", () => {
  for (const text of ["javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "ftp://example.com/file", "vbscript:x", "file:///etc/passwd", "mailto:a@b.co", "localhost:3000", "https://intranet", "see example.com", "https://localhost/x"]) {
    assert.deepEqual(kinds(text).filter((kind) => kind !== "text"), [], text);
    assert.equal(joined(linkify(text)), text);
  }
  assert.equal(hasLinks("no links here"), false);
  assert.equal(hasLinks("one https://example.com here"), true);
});

test("a scheme hidden inside a longer address cannot make a link out of it", () => {
  assert.equal(only("https://example.com/?next=javascript:alert(1)")?.kind, "link");
  assert.equal(((only("https://example.com/?next=javascript:alert(1)") as { href: string }).href).startsWith("https://example.com/"), true);
  assert.deepEqual(kinds("foo.www.example.com"), ["text"]);
  assert.deepEqual(kinds("mail me at a@www.example.com"), ["text"]);
});

test("known-bad domains, credentials, raw IPs and look-alike hosts are shown but not clickable", () => {
  assert.equal(only("https://grabify.link/ABC123")?.kind, "blocked");
  assert.equal(only("http://sub.iplogger.org/x")?.kind, "blocked");
  assert.deepEqual({ ...only("https://google.com@evil.example/login"), kind: "blocked" }.kind, "blocked");
  assert.equal((only("https://google.com@evil.example/login") as { reason: string }).reason, "credentials");
  assert.equal((only("http://192.168.0.1/admin") as { reason: string }).reason, "ip-address");
  assert.equal((only("https://xn--pple-43d.com/") as { reason: string }).reason, "lookalike");
  assert.equal(joined(linkify("x https://grabify.link/ABC123 y")), "x https://grabify.link/ABC123 y");
});

test("shorteners stay clickable but are marked; a domain that only ends the same way is not one", () => {
  const short = only("https://bit.ly/3abc") as { kind: string; shortener: boolean };
  assert.equal(short.kind, "link");
  assert.equal(short.shortener, true);
  assert.equal((only("https://sub.bit.ly/3abc") as { shortener: boolean }).shortener, true);
  assert.equal((only("https://notbit.ly/3abc") as { shortener: boolean }).shortener, false);
  assert.equal((only("https://youtu.be/abc") as { shortener: boolean }).shortener, false);
});

test("a very long address is left as text, and many addresses are all found", () => {
  assert.deepEqual(kinds(`https://example.com/${"a".repeat(2100)}`).filter((kind) => kind !== "text"), []);
  const many = Array.from({ length: 30 }, (_, index) => `https://example.com/${index}`).join(" ");
  assert.equal(linkify(many).filter((segment) => segment.kind === "link").length, 30);
});

test("rendering: links open safely in a new tab, never become previews, and do not trigger the post around them", () => {
  const link = read("components/ui/safe-link.tsx");
  assert.match(link, /target="_blank"/);
  assert.match(link, /rel="noopener noreferrer nofollow ugc"/);
  assert.match(link, /event\.stopPropagation\(\)/);
  assert.match(link, /window\.confirm/);
  const view = read("components/ui/linked-text.tsx");
  assert.doesNotMatch(view, /<img|<iframe|<video|fetch\(/);
  assert.match(view, /Link disabled/);
});

test("posts, comments and replies all render text through the same LinkedText", () => {
  assert.match(read("components/feed/clip-card.tsx"), /LinkedText/);
  assert.match(read("components/clip/clip-viewer.tsx"), /LinkedText/);
  assert.match(read("components/social/comment-section.tsx"), /LinkedText/);
});
