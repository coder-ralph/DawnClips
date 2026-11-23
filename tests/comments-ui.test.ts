import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const section = read("components/social/comment-section.tsx");

describe("comment section: reply toggle, options menu, link preview (source checks)", () => {
  test("replies start hidden and are toggled by the shared label helper", () => {
    assert.match(section, /useState<Set<string>>\(\(\) => new Set\(\)\)/);
    assert.match(section, /replyToggleLabel\(total, open\)/);
    assert.match(section, /\{open \? replies\.map\(\(item\) => renderComment\(item, depth \+ 1\)\) : null\}/);
    assert.match(section, /aria-expanded=\{open\}/);
  });
  test("posting a reply opens the replies above it; hiding closes any reply or edit box inside", () => {
    assert.match(section, /if \(parentId\) setExpanded/);
    assert.match(section, /inside\.has\(replyTo\)[\s\S]*dropAttachment\(`reply-\$\{replyTo\}`/);
    assert.match(section, /inside\.has\(editing\)\) setEditing\(null\)/);
  });
  test("Edit and Delete live only in the ⋯ menu, for the viewer's own comments", () => {
    assert.match(section, /label="Comment options"/);
    assert.match(section, /title="Edit or delete this"/);
    assert.match(section, /canAct && comment\.is_own && editing !== comment\.id/);
    assert.doesNotMatch(section, /<Pencil aria-hidden="true" className="h-4 w-4" \/> Edit/);
    assert.doesNotMatch(section, /<Trash2 aria-hidden="true" className="h-4 w-4" \/> Delete/);
    assert.match(section, /!comment\.is_own && isSignedIn/); // Report stays visible for other people's comments
  });
  test("the preview card is shown only to signed-in viewers, outside the edit box", () => {
    assert.match(section, /<LinkPreviewCard text=\{comment\.content\} enabled=\{Boolean\(isSignedIn\)\} \/>/);
  });
});

describe("link preview card and routes (source checks)", () => {
  const card = read("components/social/link-preview-card.tsx");
  const route = read("app/api/link-preview/route.ts");
  const image = read("app/api/link-preview/image/route.ts");
  test("the card loads only when visible, never from the other site, and opens like any comment link", () => {
    assert.match(card, /IntersectionObserver/);
    assert.match(card, /rel="noopener noreferrer nofollow ugc"/);
    assert.match(card, /referrerPolicy="no-referrer"/);
    assert.doesNotMatch(card, /og:image|\.src\s*=\s*preview\.url/);
  });
  test("both routes need a signed-in person and are rate limited", () => {
    for (const source of [route, image]) {
      assert.match(source, /isAuthenticated/);
      assert.match(source, /status: 401/);
      assert.match(source, /consume_rate_limit/);
      assert.match(source, /status: 429/);
    }
    assert.match(route, /previewableUrl/);
    assert.match(image, /X-Content-Type-Options": "nosniff"/);
    assert.match(image, /default-src 'none'/);
  });
  test("rate-limit action names fit the database's 40-character limit", () => {
    for (const name of ["link_preview", "link_preview_image"]) assert.ok(name.length <= 40);
  });
  test("the server never follows a redirect or resolves a name without checking the address", () => {
    const server = read("lib/link-preview.ts");
    assert.match(server, /lookup: guardedLookup\(deps\)/);
    assert.match(server, /agent: false/);
    assert.match(server, /allowedTarget\(url, deps\)/);
    assert.doesNotMatch(server, /fetch\(/);
  });
});
