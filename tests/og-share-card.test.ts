import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { allowedCardImageHosts, parseCardImageUrl, sniffCardImage } from "../lib/og/image-source";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const env = { R2_PUBLIC_URL: "https://pub.example.com/", R2_ACCOUNT_ID: "abc123def" };

test("share cards only download from the R2 hosts", () => {
  assert.deepEqual(allowedCardImageHosts(env), ["pub.example.com", "abc123def.r2.cloudflarestorage.com"]);
  assert.deepEqual(allowedCardImageHosts({}), []);
  assert.deepEqual(allowedCardImageHosts({ R2_PUBLIC_URL: "not a url", R2_ACCOUNT_ID: "a/b" }), []);

  // The public host, and the signed-URL host of the private bucket (what post photos use).
  assert.ok(parseCardImageUrl("https://pub.example.com/clips/a/b.jpg", env));
  assert.ok(parseCardImageUrl("https://abc123def.r2.cloudflarestorage.com/bucket/posts/a/b/c.webp?X-Amz-Signature=1", env));

  for (const bad of [
    "http://pub.example.com/a.jpg",
    "https://evil.example.com/a.jpg",
    "https://pub.example.com.evil.com/a.jpg",
    "https://user:pw@pub.example.com/a.jpg",
    "https://abc123def.r2.cloudflarestorage.com.evil.com/a.jpg",
    "//pub.example.com/a.jpg",
    "",
    null,
    undefined,
  ]) {
    assert.equal(parseCardImageUrl(bad, env), null, String(bad));
  }
  assert.equal(parseCardImageUrl("https://pub.example.com/a.jpg", {}), null);
});

test("downloaded bytes are identified by content, not by the response header", () => {
  assert.equal(sniffCardImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "jpeg");
  assert.equal(sniffCardImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "png");
  assert.equal(sniffCardImage(Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ", "latin1")), "webp");
  assert.equal(sniffCardImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(sniffCardImage(Buffer.from("GIF89a......")), null);
  assert.equal(sniffCardImage(new Uint8Array()), null);
});

test("the card shows the real picture, a play button only on clips and a 1/N badge only on multi-photo posts", () => {
  const card = read("lib/og/clip-card.tsx");
  // No site address inside the card any more.
  assert.doesNotMatch(card, /siteConfig\.url|\{host\}|dawnclips\.vercel\.app/);
  // Views come from the data, not a constant.
  assert.match(card, /formatCount\(card\.viewsCount\)/);
  // ...and only clips show them: a post's card has no view row.
  assert.match(card, /\{!card \|\| isClip \? \(/);
  assert.doesNotMatch(card, /["'`]0 views/);
  // Play button and duration are clip-only; the badge needs more than one photo and is "1/N".
  assert.match(card, /const isClip = card\?\.kind === "clip"/);
  assert.match(card, /\{isClip \? \(\s*<div[^>]*>\s*<svg/);
  assert.match(card, /\{isClip && card\?\.duration \?/);
  assert.match(card, /card\?\.kind === "post" && card\.imageCount > 1 \? `1\/\$\{card\.imageCount\}`/);
  // The picture is converted for the renderer (it cannot draw WebP) and falls back through several sources.
  assert.match(card, /loadCardImageDataUri/);
  assert.match(card, /loadFirstPicture/);
});

test("the post route shows the selected cover and the clip route falls back to a signed poster", () => {
  const route = read("app/(main)/clip/[id]/opengraph-image.tsx");
  assert.match(route, /clip\.cover\?\.url/);
  assert.match(route, /kind: isPost \? "post" : "clip"/);
  assert.match(route, /duration: isPost \? null : clip\.duration/);
  assert.match(route, /viewsCount: clip\.viewsCount/);
  assert.match(route, /createPlaybackUrl\(poster\)/);
  assert.match(route, /clip\.visibility !== "public"\) return renderClipCard\(null\)/);
  // /post/[id] reuses the same card.
  assert.match(read("app/(main)/post/[id]/opengraph-image.tsx"), /export default ClipOpenGraphImage/);
});

test("the image loader converts with sharp, never follows redirects and caps the download", () => {
  const loader = read("lib/og/thumbnail.ts");
  assert.match(loader, /^import "server-only";/);
  assert.match(loader, /import\("sharp"\)/);
  assert.match(loader, /redirect: "error"/);
  assert.match(loader, /maxDownloadBytes/);
  assert.match(loader, /parseCardImageUrl\(url, process\.env\)/);
  assert.match(JSON.parse(read("package.json")).dependencies.sharp, /^\^0\.35\./);
});
