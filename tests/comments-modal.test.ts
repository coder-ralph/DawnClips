import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { describe } from "node:test";
import { keyboardInset } from "../lib/keyboard-inset";
import { navigatesAway } from "../lib/modal-links";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("keyboardInset: how much of the bottom a phone keyboard covers", () => {
  test("no keyboard: the visual viewport is the whole layout viewport", () => {
    assert.equal(keyboardInset(800, { height: 800, offsetTop: 0, scale: 1 }), 0);
  });
  test("a keyboard shrinks the visual viewport from the bottom", () => {
    assert.equal(keyboardInset(800, { height: 500, offsetTop: 0, scale: 1 }), 300);
  });
  test("the page scrolled inside the visual viewport still counts only what is covered", () => {
    assert.equal(keyboardInset(800, { height: 500, offsetTop: 120, scale: 1 }), 180);
  });
  test("a few pixels of browser chrome are not a keyboard", () => {
    assert.equal(keyboardInset(800, { height: 760, offsetTop: 0, scale: 1 }), 0);
  });
  test("a pinch-zoomed page is not a keyboard", () => {
    assert.equal(keyboardInset(800, { height: 400, offsetTop: 0, scale: 2 }), 0);
  });
});

describe("openComments: the card asks, the modal answers", () => {
  const target = { clipId: "c1", authorName: "Fuego Gaming", kind: "video", count: 3 };
  async function withWindow<T>(run: (win: EventTarget, api: typeof import("../lib/ui-events")) => T) {
    const previous = (globalThis as { window?: unknown }).window;
    const win = new EventTarget();
    (globalThis as { window?: unknown }).window = win;
    try {
      return run(win, await import("../lib/ui-events"));
    } finally {
      (globalThis as { window?: unknown }).window = previous;
    }
  }

  test("with no modal mounted the request is not taken, so the card can fall back", async () => {
    await withWindow((_win, api) => assert.equal(api.openComments(target), false));
  });
  test("a modal that takes it cancels the event and gets the clip details", async () => {
    await withWindow((win, api) => {
      let seen: unknown;
      win.addEventListener(api.OPEN_COMMENTS_EVENT, (event) => {
        seen = (event as CustomEvent).detail;
        event.preventDefault();
      });
      assert.equal(api.openComments(target), true);
      assert.deepEqual(seen, target);
    });
  });
});

describe("the Comment button and the clip viewer are separate (source checks)", () => {
  const card = strip(read("components/feed/clip-card.tsx"));

  test("the Comment button on a card is a button that opens the modal, not a link to the viewer", () => {
    assert.match(card, /<button type="button" onClick=\{openCommentsModal\} aria-haspopup="dialog" className="action-btn">/);
    assert.match(card, /openComments\(\{ clipId: clip\.id, authorName: clip\.displayName, kind: clip\.kind, count: commentsCount \}\)/);
    // The only way "#comments" is still used is the fallback for a click before the modal exists.
    assert.equal((card.match(/#comments/g) ?? []).length, 1);
    assert.doesNotMatch(card, /<SeededLink href=\{clipPath\(clip, "#comments"\)\}/);
    assert.match(card, /if \(taken\) return;[\s\S]*router\.push\(clipPath\(clip, "#comments"\)\)/);
  });

  test("the video, the photos and the title still open the viewer", () => {
    assert.match(card, /onOpen=\{openViewer\}/);
    assert.match(card, /<FeedPhotos clip=\{clip\}/);
    assert.match(card, /<SeededLink href=\{clipPath\(clip\)\} seed=\{clip\}>/);
    const photos = strip(read("components/feed/feed-photos.tsx"));
    assert.match(photos, /<SeededLink\s+href=\{clipPath\(clip\)\}/);
    assert.match(photos, /href=\{clipPath\(clip, position > 0 \? `\?i=\$\{position\}` : ""\)\}/);
    // Neither opening path touches the comments modal.
    assert.doesNotMatch(photos, /openComments/);
    assert.doesNotMatch(card.slice(card.indexOf("const openViewer"), card.indexOf("const openCommentsModal")), /openComments/);
  });

  test("Home, Explore and the profile tabs all draw their clips with that same card", () => {
    assert.match(read("components/feed/feed.tsx"), /<ClipCard\b/);
    assert.match(read("components/feed/clip-list.tsx"), /<ClipCard\b/);
    assert.match(read("app/(main)/page.tsx"), /<Feed\b/);
    assert.match(read("app/(main)/explore/page.tsx"), /<ClipList\b/);
    assert.match(read("app/(main)/profile/[id]/page.tsx"), /<ClipList\b/);
  });

  test("the modal is mounted once, in the shell, for signed-in and signed-out visitors", () => {
    const shell = strip(read("components/layout/app-shell.tsx"));
    assert.match(shell, /async function CommentsHost\(\)/);
    assert.match(shell, /data\.viewer \? \{ username: data\.viewer\.username, displayName: data\.viewer\.displayName, avatarUrl: data\.viewer\.avatarUrl \} : null/);
    assert.match(shell, /<UploadHost \/>\s*<CommentsHost \/>/);
    // Request data stays behind the same Suspense boundary as the other shell islands.
    assert.ok(shell.indexOf("<CommentsHost />") < shell.indexOf("</Suspense>", shell.indexOf("<UploadHost />")));
  });
});

describe("the comments modal (source checks)", () => {
  const modal = strip(read("components/social/comments-modal.tsx"));

  test("it opens on the event, takes it, and pauses the autoplaying videos behind it", () => {
    assert.match(modal, /window\.addEventListener\(OPEN_COMMENTS_EVENT, onOpen\)/);
    assert.match(modal, /event\.preventDefault\(\);[\s\S]*pauseAllPlayers\(\);[\s\S]*setTarget\(detail\);\s*setOpen\(true\)/);
  });

  test("the box for a new comment is focused as it opens", () => {
    assert.match(modal, /requestAnimationFrame\(\(\) => root\.current\?\.querySelector\("textarea"\)\?\.focus\(\)\)/);
  });

  test("it is a sheet from the bottom on a phone and a centred dialog from sm up, lifted above the keyboard", () => {
    assert.match(modal, /max-sm:mt-auto/);
    assert.match(modal, /max-sm:rounded-t-2xl/);
    assert.match(modal, /sm:w-\[min\(calc\(100vw-2rem\),36rem\)\]/);
    assert.match(modal, /max-sm:mb-\[var\(--kb,0px\)\]/);
    assert.match(modal, /keyboardInset\(window\.innerHeight, viewport\)/);
    assert.match(modal, /dialog\.style\.removeProperty\("--kb"\)/);
  });

  test("it uses the shared Modal, shows the comments in their own layout, and has its own toasts", () => {
    assert.match(modal, /<Modal\b/);
    assert.match(modal, /<ToastProvider>/);
    assert.match(modal, /<CommentSection layout="modal" clipId=\{target\.clipId\} initialCount=\{target\.count\} viewer=\{viewer\} \/>/);
    assert.match(modal, /aria-label="Close comments"/);
  });

  test("the viewer's own comment section keeps its layout: the modal layout is opt-in", () => {
    const section = strip(read("components/social/comment-section.tsx"));
    assert.match(section, /layout = "inline"/);
    assert.match(section, /layout\?: "inline" \| "modal"/);
    const viewerContent = strip(read("components/clip/clip-viewer-content.tsx"));
    assert.match(viewerContent, /<CommentSection clipId=\{clip\.id\} initialCount=\{clip\.commentsCount\} viewer=\{viewer\} \/>/);
  });
});

describe("navigatesAway: which clicks on a link inside an overlay take the tab to another page", () => {
  const page = "https://dawnclips.vercel.app/";
  const left = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

  test("a plain click on an in-app link navigates (a name, an avatar, an @mention)", () => {
    assert.equal(navigatesAway(left, { href: "https://dawnclips.vercel.app/profile/ralph" }, page), true);
    assert.equal(navigatesAway(left, { href: "/profile/ralph" }, page), true);
    assert.equal(navigatesAway(left, { href: "/profile/ralph", target: "_self" }, page), true);
    assert.equal(navigatesAway(left, { href: "/profile/ralph?tab=posts#top" }, "https://dawnclips.vercel.app/explore"), true);
  });

  test("a link to the page that is already open still counts, so the overlay does not stay up on a no-op navigation", () => {
    assert.equal(navigatesAway(left, { href: "/profile/ralph" }, "https://dawnclips.vercel.app/profile/ralph"), true);
  });

  test("clicks that open elsewhere or stay on the page do not", () => {
    for (const modifier of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) {
      assert.equal(navigatesAway({ ...left, [modifier]: true }, { href: "/profile/ralph" }, page), false, modifier);
    }
    assert.equal(navigatesAway({ ...left, button: 1 }, { href: "/profile/ralph" }, page), false, "middle click");
    assert.equal(navigatesAway(left, { href: "/profile/ralph", target: "_blank" }, page), false);
    assert.equal(navigatesAway(left, { href: "/files/clip.mp4", download: true }, page), false);
    assert.equal(navigatesAway(left, { href: "https://example.com/watch" }, page), false);
    assert.equal(navigatesAway(left, { href: "#comments" }, "https://dawnclips.vercel.app/profile/ralph"), false);
    assert.equal(navigatesAway(left, { href: "/profile/ralph#top" }, "https://dawnclips.vercel.app/profile/ralph"), false);
    assert.equal(navigatesAway(left, { href: "http://[bad" }, page), false);
    assert.equal(navigatesAway(left, { href: "/x" }, "not a url"), false);
  });
});

describe("the comments modal does not outlive the page it was opened on", () => {
  const host = strip(read("components/social/comments-modal.tsx"));

  test("the host (mounted in the shell, so it survives navigation) closes when the pathname changes", () => {
    assert.match(host, /import \{ usePathname \} from "next\/navigation";/);
    assert.match(host, /const pathname = usePathname\(\);\s*const \[seenPathname, setSeenPathname\] = useState\(pathname\);\s*if \(seenPathname !== pathname\) \{\s*setSeenPathname\(pathname\);\s*setOpen\(false\);\s*\}/);
    // Before the early return, so hooks run in the same order on every render, and not in an effect (which would paint one frame over the new page).
    assert.ok(host.indexOf("seenPathname !== pathname") < host.indexOf("if (!target) return null;"));
    // Closing unmounts the panel (the Modal renders children only while open): reply, edit and composer state go with it.
    assert.match(read("components/ui/modal.tsx"), /\{open \? children : null\}/);
    assert.match(host, /dialog\.style\.removeProperty\("--kb"\)/);
  });

  test("following a link inside the conversation closes it straight away, not only once the route has changed", () => {
    assert.match(host, /onClick=\{closeOnLink\}/);
    assert.match(host, /closest\?\.\("a\[href\]"\)/);
    assert.match(host, /download: link\.hasAttribute\("download"\)/);
    assert.match(host, /navigatesAway\(event, clicked, window\.location\.href\)\) onClose\(\)/);
  });

  test("the other ways to close, and opening without the viewer, are unchanged", () => {
    assert.match(host, /onRequestClose=\{close\}/);
    assert.match(host, /aria-label="Close comments"/);
    assert.match(host, /onClick=\{onClose\}/);
    assert.match(host, /event\.preventDefault\(\);[\s\S]*pauseAllPlayers\(\);/);
    assert.doesNotMatch(host, /router\.push|clipPath/);
  });
});
