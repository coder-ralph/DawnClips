import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { HIDDEN_COMMENTS_LIMIT, parseHidden, readHidden, withHidden, writeHidden } from "../lib/hidden-comments";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

function fakeStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), data };
}

describe("hidden comments: what is kept on this device", () => {
  test("parseHidden accepts a list of ids and ignores everything else", () => {
    assert.deepEqual(parseHidden('["a","b"]'), ["a", "b"]);
    for (const bad of [null, "", "nonsense", "{}", "123", '"a"', "null"]) assert.deepEqual(parseHidden(bad), [], String(bad));
    assert.deepEqual(parseHidden('["a",1,null,{},"",["x"],"b"]'), ["a", "b"]);
    assert.deepEqual(parseHidden(JSON.stringify(["x".repeat(65), "ok"])), ["ok"]);
  });
  test("the list is capped and keeps the newest ids", () => {
    const many = Array.from({ length: HIDDEN_COMMENTS_LIMIT + 20 }, (_, index) => `c${index}`);
    const parsed = parseHidden(JSON.stringify(many));
    assert.equal(parsed.length, HIDDEN_COMMENTS_LIMIT);
    assert.equal(parsed.at(-1), `c${HIDDEN_COMMENTS_LIMIT + 19}`);
    const grown = withHidden(parsed, "fresh", true);
    assert.equal(grown.length, HIDDEN_COMMENTS_LIMIT);
    assert.equal(grown.at(-1), "fresh");
    assert.equal(grown.includes("c20"), false, "the oldest went first");
  });
  test("withHidden adds once and removes", () => {
    assert.deepEqual(withHidden(["a"], "b", true), ["a", "b"]);
    assert.deepEqual(withHidden(["a", "b"], "a", true), ["b", "a"]);
    assert.deepEqual(withHidden(["a", "b"], "a", false), ["b"]);
    assert.deepEqual(withHidden(["a"], "zzz", false), ["a"]);
  });
  test("each account has its own list", () => {
    const store = fakeStore();
    writeHidden(store, "user_1", ["a"]);
    writeHidden(store, "user_2", ["b"]);
    assert.deepEqual(readHidden(store, "user_1"), ["a"]);
    assert.deepEqual(readHidden(store, "user_2"), ["b"]);
    assert.deepEqual(readHidden(store, "user_3"), []);
  });
  test("missing or failing storage never throws", () => {
    assert.deepEqual(readHidden(null, "u"), []);
    assert.doesNotThrow(() => writeHidden(null, "u", ["a"]));
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("quota"); } };
    assert.deepEqual(readHidden(broken, "u"), []);
    assert.doesNotThrow(() => writeHidden(broken, "u", ["a"]));
  });
});

describe("comment section: hide / report menu, hidden row, indentation, own scrollbar (source checks)", () => {
  const section = read("components/social/comment-section.tsx");
  test("other people's comments get a ⋯ menu titled 'Hide and report' with Hide and Report", () => {
    assert.match(section, /title="Hide and report"/);
    assert.match(section, /label: "Hide comment"[^}]*setHidden\(comment\.id, true\)/);
    assert.match(section, /label: "Report comment"[^}]*setReporting\(comment\.id\)/);
    assert.match(section, /canAct && !comment\.is_own && isSignedIn/);
  });
  test("a hidden comment shows the message and a menu with Unhide and Report, and none of its content", () => {
    assert.match(section, /This comment was hidden\./);
    assert.match(section, /title="Unhide and report"/);
    assert.match(section, /label: "Unhide comment"[^}]*setHidden\(comment\.id, false\)/);
    assert.match(section, /const isHidden = Boolean\(isSignedIn\) && !comment\.is_own && hiddenIds\.includes\(comment\.id\)/);
    assert.match(section, /isHidden \? null : editing === comment\.id/);
    assert.match(section, /editing !== comment\.id && !isHidden/);
  });
  test("a person's own comments can never be hidden (they have Edit and Delete)", () => {
    assert.match(section, /!comment\.is_own && hiddenIds/);
    assert.match(section, /title="Edit or delete this"/);
  });
  test("choices are read and saved through the per-account helpers, and hiding closes an open reply box", () => {
    assert.match(section, /readHidden\(browserStorage\(\), userId\)/);
    assert.match(section, /writeHidden\(browserStorage\(\), userId, next\)/);
    assert.match(section, /if \(hide && replyTo === id\)/);
  });
  test("replies step in by one small amount at every depth", () => {
    assert.match(section, /className="thread-replies pb-3 pl-\[calc\(1rem\+36px\)\] md:pl-\[calc\(1\.25rem\+36px\)\]"/);
    assert.doesNotMatch(section, /calc\(1rem\+48px\)/);
  });
  test("the list has its own scrollbar below the header and composer, and the menus are not clipped by it", () => {
    // The viewer's list keeps its height cap; the comments modal's list fills the space it is given (components/social/comments-modal.tsx).
    assert.match(section, /className=\{modal \? "comment-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain" : "comment-scroll max-h-\[min\(34rem,60dvh\)\] overflow-y-auto"\}/);
    assert.equal((section.match(/<ActionMenu\s+floating/g) ?? []).length, 3);
    const css = read("app/globals.css");
    assert.match(css, /\.comment-scroll\s*\{[^}]*scrollbar-width: thin/);
    assert.match(css, /\.comment-scroll::-webkit-scrollbar-thumb/);
    const menu = read("components/ui/action-menu.tsx");
    assert.match(menu, /floating \? "fixed"/);
  });
  test("the ordering inside the section keeps the header and composer outside the scrolling list", () => {
    const list = section.indexOf('className={modal ? "comment-scroll');
    assert.ok(list > 0, "the scrolling list is found");
    assert.ok(section.indexOf('id="comments-title"') < list);
    assert.equal((section.match(/id="new-comment"/g) ?? []).length, 1, "the box is defined once");
    assert.ok(section.indexOf("const composerBox") < section.indexOf('id="new-comment"') && section.indexOf('id="new-comment"') < section.indexOf('<section id="comments"'), "and it is built before the section, outside the list");
    assert.ok(section.indexOf("{modal ? null : composerBox}") < list, "inline: the box sits above the list");
    assert.ok(section.indexOf('<ul className="divide-y">') > list);
    assert.ok(section.indexOf("{modal ? <div") > section.indexOf('<ul className="divide-y">'), "modal: the box is pinned under the list");
  });
});
