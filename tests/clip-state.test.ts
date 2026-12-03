import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { beforeEach } from "node:test";
import {
  beginLike,
  endLike,
  getClipState,
  publishClipState,
  publishServerClipState,
  refreshClipStates,
  resetClipState,
  subscribeClipState,
} from "../lib/clip-state";
import { getViewerSeed, seedViewer } from "../lib/viewer-seed";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const ID = "0c204dc3-c85f-478c-a83e-83e18bb7b64b";

beforeEach(() => resetClipState());

test("a clip nobody touched has no entry, so its card keeps following its props", () => {
  assert.equal(getClipState(ID), undefined);
});

test("publishing records what was learned, merges later facts, and says whether anything changed", () => {
  assert.equal(publishClipState(ID, { liked: true, likesCount: 1 }), true);
  assert.deepEqual(getClipState(ID), { liked: true, likesCount: 1 });
  assert.equal(publishClipState(ID, { commentsCount: 1 }), true);
  assert.deepEqual(getClipState(ID), { liked: true, likesCount: 1, commentsCount: 1 });
  assert.equal(publishClipState(ID, { liked: true, likesCount: 1, commentsCount: 1 }), false, "the same numbers change nothing");
  assert.equal(publishClipState(ID, {}), false);
});

test("values that are not real counts are never stored", () => {
  assert.equal(publishClipState(ID, { likesCount: -1, commentsCount: Number.NaN }), false);
  assert.equal(publishClipState(ID, { likesCount: 2.5 }), false);
  assert.equal(publishClipState(ID, { liked: "yes" as unknown as boolean }), false);
  assert.equal(getClipState(ID), undefined);
  publishClipState(ID, { likesCount: 0, commentsCount: 0 });
  assert.deepEqual(getClipState(ID), { likesCount: 0, commentsCount: 0 }, "zero is a real count");
});

test("only the clip that changed is told, and an unsubscribed listener hears nothing", () => {
  const other = "11111111-1111-1111-1111-111111111111";
  let heard = 0;
  let heardOther = 0;
  const stop = subscribeClipState(ID, () => heard++);
  subscribeClipState(other, () => heardOther++);
  publishClipState(ID, { likesCount: 3 });
  publishClipState(ID, { likesCount: 3 });
  assert.deepEqual([heard, heardOther], [1, 0]);
  stop();
  publishClipState(ID, { likesCount: 4 });
  assert.equal(heard, 1);
});

test("a server answer never undoes a like whose request is still running, but comments always follow it", () => {
  publishClipState(ID, { liked: true, likesCount: 6 });
  beginLike(ID);
  assert.equal(publishClipState(ID, { liked: false, likesCount: 5, commentsCount: 2 }, "server"), true);
  assert.deepEqual(getClipState(ID), { liked: true, likesCount: 6, commentsCount: 2 });
  endLike(ID);
  publishClipState(ID, { liked: false, likesCount: 5 }, "server");
  assert.deepEqual(getClipState(ID), { liked: false, likesCount: 5, commentsCount: 2 });
});

test("a fresh load is shared only when it differs from what the card showed, or when this tab already has an entry", () => {
  const known = { liked: false, likesCount: 0, commentsCount: 0 };
  assert.equal(publishServerClipState(ID, { liked: false, likesCount: 0 }, known), false, "equal to the card: nothing to correct");
  assert.equal(getClipState(ID), undefined, "so nothing is stored and later fresh props are not shadowed");
  assert.equal(publishServerClipState(ID, { liked: true, likesCount: 1 }, known), true, "the card was behind");
  assert.deepEqual(getClipState(ID), { liked: true, likesCount: 1 });
  assert.equal(publishServerClipState(ID, { liked: true, likesCount: 2 }, known), true, "an existing entry is always brought up to date");
  resetClipState();
  assert.equal(publishServerClipState(ID, { commentsCount: 4 }, { likesCount: 1 }), true, "a number the card did not show is recorded");
  resetClipState();
  assert.equal(publishServerClipState(ID, { liked: true, likesCount: 1 }, null), true, "a direct visit has nothing to compare with");
  resetClipState();
  assert.equal(publishServerClipState(ID, { liked: undefined, likesCount: 1 }, { liked: false, likesCount: 1 }), false, "an unknown like is not an answer");
});

test("a list loaded from the server refreshes only the clips this tab already has an entry for", () => {
  const other = "22222222-2222-2222-2222-222222222222";
  publishClipState(ID, { liked: true, likesCount: 1, commentsCount: 1 });
  refreshClipStates([
    { id: ID, liked: true, likesCount: 4, commentsCount: 3 },
    { id: other, liked: false, likesCount: 9, commentsCount: 9 },
  ]);
  assert.deepEqual(getClipState(ID), { liked: true, likesCount: 4, commentsCount: 3 });
  assert.equal(getClipState(other), undefined);
  refreshClipStates([{ id: ID, likesCount: 5, commentsCount: 3 }]);
  assert.deepEqual(getClipState(ID), { liked: true, likesCount: 5, commentsCount: 3 }, "a missing like flag leaves the known one alone");
});

test("the report: like and comment in the viewer, and the card behind it follows (the numbers a card and its viewer would show)", () => {
  // The card was loaded as 0 likes, 0 comments. The viewer opens on a seed of those numbers and then loads the truth.
  seedViewer({ id: ID, kind: "photo", title: "Play Lesley", likesCount: 0, commentsCount: 0, liked: false });
  const cardNow = () => ({ liked: getClipState(ID)?.liked ?? false, likes: getClipState(ID)?.likesCount ?? 0, comments: getClipState(ID)?.commentsCount ?? 0 });
  publishServerClipState(ID, { liked: true, likesCount: 1 }, getViewerSeed(ID));
  publishServerClipState(ID, { commentsCount: 1 }, getViewerSeed(ID));
  assert.deepEqual(cardNow(), { liked: true, likes: 1, comments: 1 }, "closing the viewer leaves the card as the viewer showed it");
  // Unliking and deleting the comment in the viewer reach the card as well.
  publishClipState(ID, { liked: false, likesCount: 0 });
  publishClipState(ID, { commentsCount: 0 });
  assert.deepEqual(cardNow(), { liked: false, likes: 0, comments: 0 });
  // Opening the post again seeds the viewer with what this tab knows, not with the card's first props.
  seedViewer({ id: ID, kind: "photo", title: "Play Lesley", likesCount: 0, commentsCount: 0, liked: false });
  publishClipState(ID, { liked: true, likesCount: 7, commentsCount: 2 });
  seedViewer({ id: ID, kind: "photo", title: "Play Lesley", description: "", heroTags: [], likesCount: 0, commentsCount: 0, liked: false });
  const seed = getViewerSeed(ID);
  assert.deepEqual([seed?.liked, seed?.likesCount, seed?.commentsCount], [true, 7, 2]);
  assert.equal(seed?.complete, true);
});

test("the pieces are wired: one shared state for the button, the cards, the viewer, the comment count and the feed", () => {
  const like = strip(read("components/social/like-button.tsx"));
  assert.match(like, /useClipLike\(clipId, liked, count\)/);
  assert.doesNotMatch(like, /useState\(\{ liked, count \}\)/, "the heart no longer keeps a private copy of its props");
  assert.match(like, /if \(isLikeInFlight\(clipId\)\) return/);
  assert.match(like, /publishClipState\(clipId, previous\)/, "a failed like is rolled back for every place showing it");
  assert.equal([...like.matchAll(/endLike\(clipId\)/g)].length, 1);
  assert.match(like, /finally \{\s*endLike\(clipId\);/);

  const card = strip(read("components/feed/clip-card.tsx"));
  assert.match(card, /useClipComments\(clip\.id, clip\.commentsCount\)/);
  assert.match(card, /formatCount\(commentsCount\)/);
  assert.doesNotMatch(card, /formatCount\(clip\.commentsCount\)/);

  const viewer = strip(read("components/clip/clip-viewer.tsx"));
  assert.match(viewer, /useClipComments\(clip\.id, clip\.commentsCount\)/);
  assert.match(viewer, /formatCount\(commentsCount\)/);
  assert.doesNotMatch(viewer, /formatCount\(clip\.commentsCount\)/);
  assert.match(viewer, /publishServerClipState\(clip\.id, \{ liked: likedKnown \? liked : undefined, likesCount: clip\.likesCount \}, getViewerSeed\(clip\.id\)\)/);
  assert.match(viewer, /if \(sharedState\.current === signature\) return/, "a hidden-then-shown viewer does not republish old numbers");
  assert.match(strip(read("components/clip/clip-viewer-content.tsx")), /likedKnown=\{!signedIn \|\| Boolean\(flags\?\.ok\)\}/);

  const comments = strip(read("components/social/comment-section.tsx"));
  assert.match(comments, /publishServerClipState\(clipId, \{ commentsCount: count \}, getViewerSeed\(clipId\)\)/);
  assert.match(comments, /else publishClipState\(clipId, \{ commentsCount: count \}\)/);
  assert.match(comments, /if \(sharedCount\.current === count\) return/);

  assert.match(strip(read("components/feed/feed.tsx")), /refreshClipStates\(body\.clips\)/);
  assert.match(strip(read("lib/viewer-seed.ts")), /getClipState\(input\.id\)/);
});
