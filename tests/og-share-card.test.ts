import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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

test("the card is a full-bleed picture with the creator bottom-left, a play button on clips and views in a pill", () => {
  const card = read("lib/og/clip-card.tsx");
  // No site address inside the card.
  assert.doesNotMatch(card, /siteConfig\.url|\{host\}|dawnclips\.vercel\.app/);
  // Views come from the data, not a constant, and sit in the pill with the eye icon, for clips only.
  assert.match(card, /formatCount\(card\.viewsCount\)/);
  assert.match(card, /\{isClip \? \(\s*<div[^>]*>\s*<svg[^>]*>\s*<path d="M2 12s3\.6-7/);
  assert.doesNotMatch(card, /["'`]0 views/);
  // The picture fills the whole card (no separate framed thumbnail, no strip under it).
  assert.match(card, /<img src=\{thumbnail\} alt="" width=\{inner\.width\} height=\{inner\.height\}/);
  assert.doesNotMatch(card, /const frame = |marginTop: 22/);
  // Edge to edge: the image is the card. No dark canvas, inset frame, border or rounded clipping around the picture.
  const body = card.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.match(body, /width: clipCardSize\.width,\s*height: clipCardSize\.height,/);
  assert.doesNotMatch(body, /const canvas\b|canvas\.|#05030f"\s*,\s*color|borderRadius: inner\.radius|padding: canvas/);
  assert.match(body, /\.\.\.fill, objectFit: "cover"/);
  // A scrim keeps the logo, title and creator readable on any picture: a flat dim plus gradients toward the text.
  assert.match(body, /\.\.\.fill, background: "rgba\(5,3,15,0\.1\)"/);
  assert.match(body, /linear-gradient\(90deg, rgba\(5,3,15,0\.88\)/);
  assert.match(body, /linear-gradient\(180deg, rgba\(5,3,15,0\.68\)/);
  assert.match(body, /linear-gradient\(0deg, rgba\(5,3,15,0\.9\)/);
  // Creator: avatar, display name and username only; no tags or other labels, no duration.
  assert.doesNotMatch(card, /tagLabel|heroTags|formatDuration|duration/);
  assert.match(card, /card\?\.displayName/);
  assert.match(card, /`@\$\{cut\(card\.username, 24\)\}`/);
  // Play button is clip-only; the badge needs more than one photo and is "1/N".
  assert.match(card, /const isClip = card\?\.kind === "clip"/);
  assert.match(card, /\{isClip \? \(\s*<div\s+style=\{\{\s*display: "flex",\s*position: "absolute",/);
  assert.match(card, /card\?\.kind === "post" && card\.imageCount > 1 \? `1\/\$\{card\.imageCount\}`/);
  // The picture is converted for the renderer (it cannot draw WebP) and falls back through several sources.
  assert.match(card, /loadFirstCardImage/);
  // Bold Geist for the title, bundled with its licence.
  assert.match(card, /loadCardFonts\(\)/);
  assert.match(read("lib/og/fonts.ts"), /geist-sans-latin-700-normal\.woff/);
  assert.ok(existsSync(new URL("../lib/og/fonts/OFL.txt", import.meta.url)));
  assert.ok(existsSync(new URL("../lib/og/fonts/geist-sans-latin-700-normal.woff", import.meta.url)));
});

test("the post route shows the selected cover and the clip route falls back to a signed poster", () => {
  const route = read("app/(main)/clip/[id]/opengraph-image.tsx");
  assert.match(route, /clip\.cover\?\.url/);
  assert.match(route, /kind: isPost \? "post" : "clip"/);
  assert.doesNotMatch(route, /heroTags|duration/);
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
