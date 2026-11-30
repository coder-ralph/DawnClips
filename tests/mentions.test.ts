import assert from "node:assert/strict";
import test from "node:test";
import { applyMention, extractMentionHandles, findMentionTrigger, insertMentionStarter, splitMentions } from "../lib/mentions";
import { autoScrollSpeed, indexAtPoint, moveIndex, moveToFront } from "../lib/photo-order";
import { pushPayload } from "../lib/push-message";

test("splitMentions: finds @username, keeps every character, lower-cases the handle", () => {
  const parts = splitMentions("hi @CoderRalph and @dawn_clips!");
  assert.deepEqual(parts, [
    { kind: "text", text: "hi " },
    { kind: "mention", text: "@CoderRalph", handle: "coderralph" },
    { kind: "text", text: " and " },
    { kind: "mention", text: "@dawn_clips", handle: "dawn_clips" },
    { kind: "text", text: "!" },
  ]);
  const text = "a @abc b\n@xyz";
  assert.equal(splitMentions(text).map((part) => part.text).join(""), text, "joined, the parts are exactly the input");
});

test("splitMentions: e-mail addresses, @@name, links, too-short and too-long names are not mentions", () => {
  for (const text of ["mail me@host.com", "@@name", "see https://x.com/@abcd", "@ab", "a+@abc", "x.@abc", "path/@abc"]) {
    assert.deepEqual(extractMentionHandles(text), [], text);
  }
  assert.deepEqual(extractMentionHandles(`@${"a".repeat(21)}`), [], "21 characters is longer than a username");
  assert.deepEqual(extractMentionHandles(`@${"a".repeat(20)}`), ["a".repeat(20)]);
  assert.deepEqual(extractMentionHandles("(@abc) \"@def\" ,@ghi"), ["abc", "def", "ghi"], "punctuation before and after is fine");
  assert.deepEqual(extractMentionHandles("@abc\n@def"), ["abc", "def"], "a line break ends a mention");
});

test("extractMentionHandles: each person once, in order of first appearance, whatever the case", () => {
  assert.deepEqual(extractMentionHandles("@Bob_1 @alice @bob_1 @ALICE"), ["bob_1", "alice"]);
  assert.deepEqual(extractMentionHandles(""), []);
});

test("findMentionTrigger: opens at an @ that starts the text or follows a space, and covers the whole word", () => {
  assert.deepEqual(findMentionTrigger("@", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(findMentionTrigger("hi @ra", 6), { start: 3, end: 6, query: "ra" });
  assert.deepEqual(findMentionTrigger("hi @ralph there", 6), { start: 3, end: 9, query: "ra" }, "the caret is inside the word");
  assert.deepEqual(findMentionTrigger("a\n@bo", 5), { start: 2, end: 5, query: "bo" });
  assert.equal(findMentionTrigger("me@host", 7), null, "an e-mail address");
  assert.equal(findMentionTrigger("@@a", 3), null);
  assert.equal(findMentionTrigger("hi @ra there", 12), null, "the caret is past the word");
  assert.equal(findMentionTrigger("hi @ra there", 8), null, "the caret is after a space");
  assert.equal(findMentionTrigger("hello", 5), null);
  assert.equal(findMentionTrigger("", 0), null);
  assert.equal(findMentionTrigger("@abc", 99)?.query, "abc", "a caret past the end is clamped");
});

test("applyMention: replaces the typed @query with @username and a space, and puts the caret after it", () => {
  const trigger = findMentionTrigger("hi @ra", 6)!;
  assert.deepEqual(applyMention("hi @ra", trigger, "ralph"), { value: "hi @ralph ", caret: 10 });
  const inner = findMentionTrigger("hi @ra there", 6)!;
  assert.deepEqual(applyMention("hi @ra there", inner, "ralph"), { value: "hi @ralph there", caret: 9 }, "no second space; the caret sits right after the name");
  const middle = findMentionTrigger("hi @ralph", 4)!;
  assert.equal(applyMention("hi @ralph", middle, "bob").value, "hi @bob ", "the rest of the typed word is replaced");
});

test("insertMentionStarter: puts an @ at the caret, with a space in front when a word touches it", () => {
  assert.deepEqual(insertMentionStarter("", 0, 0), { value: "@", caret: 1 });
  assert.deepEqual(insertMentionStarter("hello", 5, 5), { value: "hello @", caret: 7 });
  assert.deepEqual(insertMentionStarter("hello ", 6, 6), { value: "hello @", caret: 7 });
  assert.deepEqual(insertMentionStarter("a\n", 2, 2), { value: "a\n@", caret: 3 });
  assert.deepEqual(insertMentionStarter("abc def", 3, 7), { value: "abc @", caret: 5 }, "a selection is replaced");
  assert.deepEqual(insertMentionStarter("abc", null, null), { value: "abc @", caret: 5 }, "no selection means the end");
  // What the button inserts always opens the suggestions.
  const out = insertMentionStarter("hello", 5, 5);
  assert.deepEqual(findMentionTrigger(out.value, out.caret), { start: 6, end: 7, query: "" });
});

test("photo order: moving, making a cover, hit testing and auto-scroll speed", () => {
  assert.deepEqual(moveIndex(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moveIndex(["a", "b", "c", "d"], 3, 1), ["a", "d", "b", "c"]);
  assert.deepEqual(moveIndex(["a", "b"], 1, 5), ["a", "b"], "out of range changes nothing");
  assert.deepEqual(moveIndex(["a", "b"], -1, 0), ["a", "b"]);
  const original = ["a", "b", "c"];
  moveIndex(original, 0, 2);
  assert.deepEqual(original, ["a", "b", "c"], "the input is never changed");
  assert.deepEqual(moveToFront([1, 2, 3, 4], 2), [3, 1, 2, 4]);
  assert.deepEqual(moveToFront([1, 2, 3], 0), [1, 2, 3], "the cover stays the cover");
  const boxes = [
    { left: 0, top: 0, right: 100, bottom: 100 },
    { left: 108, top: 0, right: 208, bottom: 100 },
  ];
  assert.equal(indexAtPoint(boxes, 50, 50), 0);
  assert.equal(indexAtPoint(boxes, 150, 99), 1);
  assert.equal(indexAtPoint(boxes, 104, 50), -1, "in the gap between tiles");
  assert.equal(autoScrollSpeed(300, 0, 600), 0, "the middle does not scroll");
  assert.ok(autoScrollSpeed(10, 0, 600) < 0, "near the top scrolls up");
  assert.ok(autoScrollSpeed(595, 0, 600) > 0, "near the bottom scrolls down");
  assert.ok(Math.abs(autoScrollSpeed(-50, 0, 600)) <= 16, "capped");
  assert.ok(Math.abs(autoScrollSpeed(0, 0, 600)) > Math.abs(autoScrollSpeed(40, 0, 600)), "faster nearer the edge");
});

test("push notifications: a mention says where it happened and opens the post or its comments", () => {
  const post = pushPayload({ id: "n1", type: "mention_post", actor_name: "coderralph", clip_id: "c1", clip_kind: "video" });
  assert.equal(post?.body, "coderralph mentioned you in a post");
  assert.equal(post?.url, "/clip/c1");
  const comment = pushPayload({ id: "n2", type: "mention_comment", actor_name: "coderralph", clip_id: "c1", clip_kind: "photo" });
  assert.equal(comment?.body, "coderralph mentioned you in a comment");
  assert.match(comment?.url ?? "", /#comments$/);
  assert.equal(pushPayload({ id: "n3", type: "mention_comment", actor_name: "x" })?.url, "/notifications", "no clip: the list");
  assert.equal(post?.tag, "dawnclips-n1");
});
