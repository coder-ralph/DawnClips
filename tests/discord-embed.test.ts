import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { canEmbed, embedPlayer, embedPosterPath, embedVideoPath, isDiscordCrawler, withDiscordVideo } from "../lib/embed-video";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
/** Source without block and line comments, so a rule is checked against code and not against what a comment says. */
const code = (path: string) => read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const id = "b5af1320-8053-45bf-b027-a29cf970f26c";

test("only Discord's crawler is recognised", () => {
  assert.equal(isDiscordCrawler("Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)"), true);
  assert.equal(isDiscordCrawler("discordbot"), true);
  for (const other of [
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Facebot",
    "Twitterbot/1.0",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    "Googlebot/2.1",
    "",
    null,
    undefined,
  ]) {
    assert.equal(isDiscordCrawler(other), false, String(other));
  }
});

test("only a published, public video can be embedded", () => {
  assert.equal(canEmbed({ status: "published", visibility: "public", kind: "video" }), true);
  assert.equal(canEmbed({ status: "published", visibility: "public" }), true);
  assert.equal(canEmbed({ status: "published", visibility: "unlisted", kind: "video" }), false);
  assert.equal(canEmbed({ status: "published", visibility: "private", kind: "video" }), false);
  assert.equal(canEmbed({ status: "published", visibility: "public", kind: "photo" }), false);
  for (const status of ["pending", "processing", "failed", "removed", undefined]) {
    assert.equal(canEmbed({ status, visibility: "public", kind: "video" }), false, String(status));
  }
  assert.equal(canEmbed({}), false);
});

test("the Discord metadata points at a direct https .mp4 and a poster, and leaves the rest of the page alone", () => {
  const base = {
    title: "Harley Brilliant Damage 75%",
    description: "Watch Ralph's MLBB highlight.",
    alternates: { canonical: `https://dawnclips.vercel.app/clip/${id}` },
    openGraph: { type: "video.other" as const, siteName: "DawnClips", title: "t", description: "d", url: `https://dawnclips.vercel.app/clip/${id}`, locale: "en_US" },
    twitter: { card: "summary_large_image" as const, title: "t", description: "d" },
  };
  const out = withDiscordVideo(base, { siteUrl: "https://dawnclips.vercel.app/", id, title: "Harley", description: "Desc", alt: "Alt" });

  const video = `https://dawnclips.vercel.app/clip/${id}/video.mp4`;
  const poster = `https://dawnclips.vercel.app/clip/${id}/poster.jpg`;
  assert.equal(embedVideoPath(id), `/clip/${id}/video.mp4`);
  assert.equal(embedPosterPath(id), `/clip/${id}/poster.jpg`);
  assert.deepEqual(out.openGraph?.videos, [{ url: video, secureUrl: video, type: "video/mp4", width: embedPlayer.width, height: embedPlayer.height }]);
  assert.deepEqual(out.openGraph?.images, [{ url: poster, width: embedPlayer.width, height: embedPlayer.height, type: "image/jpeg", alt: "Alt" }]);
  assert.equal((out.openGraph as { type?: string }).type, "video.other");
  // Existing fields survive.
  assert.equal(out.openGraph?.siteName, "DawnClips");
  assert.equal(out.openGraph?.url, base.openGraph.url);
  assert.deepEqual(out.alternates, base.alternates);
  assert.equal(out.title, base.title);
  // Landscape 16:9, a little larger than the 640x360 minimum most players assume.
  assert.ok(embedPlayer.width >= 1280 && embedPlayer.width / embedPlayer.height === 16 / 9);
  // The X-style player card carries the same file as its stream.
  const twitter = out.twitter as { card: string; players: Array<{ streamUrl: string; playerUrl: string }>; images: string[] };
  assert.equal(twitter.card, "player");
  assert.equal(twitter.players[0].streamUrl, video);
  assert.equal(twitter.players[0].playerUrl, `https://dawnclips.vercel.app/embed/${id}`);
  assert.deepEqual(twitter.images, [poster]);
});

test("the page only adds video tags for Discord, for public videos", () => {
  const meta = code("lib/clip-metadata.ts");
  // Non-public clips return before anything about the video is built.
  assert.ok(meta.indexOf('clip.visibility !== "public"') < meta.indexOf("withDiscordVideo("));
  assert.match(meta, /if \(photo \|\| !isDiscordCrawler\(\(await headers\(\)\)\.get\("user-agent"\)\)\) return metadata;/);
  // The ordinary metadata (what Facebook, Messenger, Threads and X read) is built without any video tags.
  const ordinary = meta.slice(0, meta.indexOf("if (photo ||"));
  assert.doesNotMatch(ordinary, /videos|og:video|player/);
});

test("the video and poster endpoints serve public clips to signed-out visitors only", () => {
  for (const route of ["app/(main)/clip/[id]/video.mp4/route.ts", "app/(main)/clip/[id]/poster.jpg/route.ts"]) {
    const source = code(route);
    assert.match(source, /loadEmbedSource\(id\)/, route);
    // Never the caller's session: the responses are cached for everyone.
    assert.doesNotMatch(source, /@clerk|auth\(\)|cookies\(|headers\(\)/, route);
    assert.match(source, /status: 404/, route);
  }
  const loader = code("lib/embed-source.ts");
  assert.match(loader, /clerk_user_id: null/);
  assert.match(loader, /if \(!canEmbed\(row\)\) return null;/);
  assert.doesNotMatch(loader, /@clerk|auth\(\)/);
  assert.match(loader, /\/\^\[0-9a-f-\]\{36\}\$\/i\.test\(id\)/);
});

test("the video endpoint redirects to a fresh file URL and is not cached for long", () => {
  const route = code("app/(main)/clip/[id]/video.mp4/route.ts");
  assert.match(route, /status: 302/);
  assert.match(route, /location: source\.videoUrl/);
  assert.match(route, /s-maxage=60/);
  // Not under /api/ (robots.txt disallows it) and it ends in .mp4 like Discord expects.
  assert.match(read("app/robots.ts"), /"\/api\/"/);
  assert.match(embedVideoPath(id), /\.mp4$/);
  assert.doesNotMatch(embedVideoPath(id), /^\/api\//);
  // The signed URL it hands out is the one the player uses, so it lives as long as CLIP_PLAYBACK_URL_TTL_SECONDS.
  assert.match(code("lib/embed-source.ts"), /buildClipPlayback\(row\)/);
});

test("the poster is a plain 16:9 JPEG and falls back to the plain DawnClips image, never to a broken image", () => {
  const route = code("app/(main)/clip/[id]/poster.jpg/route.ts");
  assert.match(route, /loadFirstCardImage\(source\.pictures, embedPlayer\)/);
  assert.match(route, /content-type": image\.mime/);
  // The card route has a build-specific hash in its path, so the fallback is the static image.
  assert.match(route, /new URL\("\/og\.png", request\.url\)/);
  assert.ok(existsSync(new URL("../public/og.png", import.meta.url)));
});
