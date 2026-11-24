import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { REPLY_PAGE_SIZE, nextRevealCount, replyToggleLabel, threadReplies, threadRootId } from "../lib/comment-tree";

type C = { id: string; parent_id: string | null; created_at: string };
const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString();
const c = (id: string, parent: string | null, minutes: number): C => ({ id, parent_id: parent, created_at: at(minutes) });

describe("reply button text", () => {
  test("View 1 reply / View N replies, with thousands separators, and no Hide text", () => {
    assert.equal(replyToggleLabel(1), "View 1 reply");
    assert.equal(replyToggleLabel(2), "View 2 replies");
    assert.equal(replyToggleLabel(51), "View 51 replies");
    assert.equal(replyToggleLabel(1234), "View 1,234 replies");
  });
});

describe("one flat list of replies per top-level comment", () => {
  // The case from the bug report: a comment with 5 replies, two direct and three nested.
  const list = [
    c("root", null, 0),
    c("a", "root", 10),
    c("b", "root", 20),
    c("a1", "a", 30),
    c("a1x", "a1", 40),
    c("b1", "b", 50),
    c("other", null, 5),
    c("other1", "other", 6),
  ];
  test("every reply at every depth is in the list, so the number on the button is exactly what opens", () => {
    assert.deepEqual(threadReplies(list, "root").map((item) => item.id), ["a", "b", "a1", "a1x", "b1"]);
    assert.equal(threadReplies(list, "root").length, 5);
  });
  test("it is ordered by time alone, not by nesting, and not by the order of the input", () => {
    const shuffled = [...list].reverse();
    assert.deepEqual(threadReplies(shuffled, "root").map((item) => item.id), ["a", "b", "a1", "a1x", "b1"]);
    const late = [c("r", null, 0), c("x", "r", 100), c("y", "x", 5 * 24 * 60), c("z", "r", 50)];
    assert.deepEqual(threadReplies(late, "r").map((item) => item.id), ["z", "x", "y"], "a reply posted days later comes after, wherever it hangs");
  });
  test("replies posted at the same moment keep one fixed order", () => {
    const tied = [c("r", null, 0), c("b", "r", 5), c("a", "r", 5), c("c", "r", 5)];
    assert.deepEqual(threadReplies(tied, "r").map((item) => item.id), ["a", "b", "c"]);
    assert.deepEqual(threadReplies([...tied].reverse(), "r").map((item) => item.id), ["a", "b", "c"]);
  });
  test("another comment's replies and unparseable dates do not break it", () => {
    assert.deepEqual(threadReplies(list, "other").map((item) => item.id), ["other1"]);
    assert.deepEqual(threadReplies(list, "a1x"), []);
    assert.deepEqual(threadReplies(list, "missing"), []);
    const odd = [c("r", null, 0), { id: "bad", parent_id: "r", created_at: "not a date" }, c("ok", "r", 5)];
    assert.equal(threadReplies(odd, "r").length, 2);
  });
  test("a top-level comment is found from any reply in its thread", () => {
    assert.equal(threadRootId(list, "a1x"), "root");
    assert.equal(threadRootId(list, "b"), "root");
    assert.equal(threadRootId(list, "root"), "root");
    assert.equal(threadRootId(list, "other1"), "other");
    assert.equal(threadRootId(list, "missing"), null);
    const loop = [{ id: "p", parent_id: "q", created_at: at(0) }, { id: "q", parent_id: "p", created_at: at(1) }];
    assert.equal(threadRootId(loop, "p"), null, "a damaged loop cannot hang the page");
  });
});

describe("showing replies ten at a time", () => {
  test("the page size is 10", () => assert.equal(REPLY_PAGE_SIZE, 10));
  test("37 replies show 10, 20, 30, 37", () => {
    const steps: number[] = [];
    let shown = 0;
    while (shown < 37) {
      shown = nextRevealCount(shown, 37);
      steps.push(shown);
    }
    assert.deepEqual(steps, [10, 20, 30, 37]);
  });
  test("a small thread opens whole, and nothing goes past the total", () => {
    assert.equal(nextRevealCount(0, 5), 5);
    assert.equal(nextRevealCount(0, 10), 10);
    assert.equal(nextRevealCount(10, 11), 11);
    assert.equal(nextRevealCount(37, 37), 37);
    assert.equal(nextRevealCount(-3, 20), 10);
    assert.equal(nextRevealCount(0, 0), 0);
  });
});
