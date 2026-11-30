import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cleanTagText, dedupeTags, heroById, heroForTagText, isValidTag, sameTag, tagKey, tagLabel } from "../lib/heroes";
import { clipEditSchema, heroTags, uploadInitiateSchema } from "../lib/validations/clip";
import { postInitiateSchema } from "../lib/validations/post";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const WRITTEN = ["flawlesstaking", "FlawlessTanking", "fanart", "FanArt", "LateNightGrind", "MLBBMemories", "Legendary", "MANIAC", "SAVAGE", "TripleKill"];

test("a tag keeps the capitalisation it was typed with, whatever it is", () => {
  for (const tag of WRITTEN) {
    assert.equal(cleanTagText(tag), tag, tag);
    assert.ok(isValidTag(tag), tag);
    assert.equal(tagLabel(tag), tag, "shown exactly as saved");
  }
});

test("a tag keeps its spaces and hyphens where they were typed, and none are added", () => {
  assert.equal(cleanTagText("DawnClipsUpdate"), "DawnClipsUpdate");
  assert.equal(cleanTagText("Dawn Clips Update"), "Dawn Clips Update");
  assert.equal(cleanTagText("Dawn-Clips-Update"), "Dawn-Clips-Update");
  assert.equal(cleanTagText("dawn-clips-update"), "dawn-clips-update", "lower case with hyphens is not 'prettified'");
  for (const tag of ["DawnClipsUpdate", "Dawn Clips Update", "Dawn-Clips-Update", "4K Clutch"]) {
    assert.equal(tagLabel(tag), tag);
    assert.ok(isValidTag(tag), tag);
  }
});

test("cleanTagText only tidies: stray characters, extra spaces, the ends and the length", () => {
  assert.equal(cleanTagText("  Late   Night  "), "Late Night");
  assert.equal(cleanTagText("#LateNightGrind"), "LateNightGrind");
  assert.equal(cleanTagText("Terizla!! "), "Terizla");
  assert.equal(cleanTagText("Exp/Lane"), "Exp Lane");
  assert.equal(cleanTagText("Dawn_Clips"), "Dawn Clips");
  assert.equal(cleanTagText("-Dawn-"), "Dawn");
  assert.equal(cleanTagText("Ñandú"), "Nandu", "accents are dropped");
  assert.equal(cleanTagText("###"), "");
  assert.equal(cleanTagText("🔥"), "");
  const long = cleanTagText("Ab ".repeat(30));
  assert.ok(long.length <= 40 && isValidTag(long), "cut to 40 without leaving a space at the end");
});

test("isValidTag: letters, numbers, spaces and hyphens inside, 1 to 40 characters", () => {
  for (const ok of ["a", "A1", "4K Clutch", "x".repeat(40), "a-b", "a - b"]) assert.ok(isValidTag(ok), ok);
  for (const bad of ["", " a", "a ", "-a", "a-", "a  b", "a_b", "a!", "é", "x".repeat(41), "a\nb"]) assert.ok(!isValidTag(bad), JSON.stringify(bad));
});

test("tags are the same tag when only the capitalisation differs, and that is the only difference", () => {
  assert.ok(sameTag("MLBBMemories", "mlbbmemories"));
  assert.ok(sameTag("FanArt", "FANART"));
  assert.ok(!sameTag("Dawn Clips", "DawnClips"));
  assert.ok(!sameTag("Dawn Clips", "Dawn-Clips"));
  assert.equal(tagKey(" SAVAGE "), "savage");
  assert.deepEqual(dedupeTags(["FanArt", "fanart", "MANIAC", "Fanart", "maniac"]), ["FanArt", "MANIAC"], "the first spelling stays");
});

test("heroes are stored by id and shown by name; a hero's name in any spacing picks the hero", () => {
  assert.equal(tagLabel("terizla"), "Terizla");
  assert.equal(heroById("Terizla")?.id, "terizla", "an id in another capitalisation still finds the hero");
  assert.equal(tagLabel("TERIZLA"), "Terizla");
  for (const text of ["Lapu-Lapu", "lapu lapu", "LAPULAPU", "yu zhong", "Yu-Zhong"]) assert.ok(heroForTagText(text), text);
  assert.equal(heroForTagText("lapu lapu")?.id, "lapu-lapu");
  assert.equal(heroForTagText("MLBBMemories"), null);
  assert.equal(heroForTagText("###"), null);
});

test("server: the tag list accepts every spelling above, up to 5, and rejects repeats that differ only by capitals", () => {
  const distinct = ["flawlesstaking", "FlawlessTanking", "FanArt", "LateNightGrind", "MLBBMemories"];
  assert.equal(heroTags.safeParse(distinct).success, true);
  assert.equal(heroTags.safeParse(["Legendary", "MANIAC", "SAVAGE", "TripleKill", "fanart"]).success, true);
  assert.equal(heroTags.safeParse(["Dawn Clips Update", "Dawn-Clips-Update", "DawnClipsUpdate"]).success, true);
  assert.equal(heroTags.safeParse([...distinct, "SAVAGE"]).success, false, "more than 5");
  assert.equal(heroTags.safeParse(["FanArt", "fanart"]).success, false);
  assert.equal(heroTags.safeParse(["MANIAC", "maniac"]).success, false);
  assert.equal(heroTags.safeParse(["a_b"]).success, false);
  assert.equal(heroTags.safeParse(["x".repeat(41)]).success, false);
  assert.match(JSON.stringify(heroTags.safeParse(["FanArt", "fanart"]).error?.issues), /unique/);
  assert.equal(heroTags.safeParse(["MLBBMemories"]).data?.[0], "MLBBMemories", "the text is passed on untouched");
});

test("every place that saves tags uses that same list: new clip, new photo post and edit", () => {
  const video = uploadInitiateSchema.safeParse({ title: "t", fileName: "a.mp4", mimeType: "video/mp4", fileSize: 1000, visibility: "public", heroTags: ["MLBBMemories", "Dawn Clips Update"] });
  assert.equal(video.success && video.data.heroTags.join("|"), "MLBBMemories|Dawn Clips Update");
  const photo = postInitiateSchema.safeParse({ visibility: "public", heroTags: ["SAVAGE"], files: [{ mimeType: "image/jpeg", size: 1000, width: 10, height: 10 }] });
  assert.equal(photo.success && photo.data.heroTags[0], "SAVAGE");
  assert.equal(clipEditSchema.safeParse({ title: "t", description: "", heroTags: ["fanart", "FanArt"] }).success, false);
  assert.equal(clipEditSchema.safeParse({ title: "t", description: "", heroTags: ["TripleKill", "Legendary"] }).success, true);
});

test("the tag picker keeps the typed text, matches case-insensitively, and the display never reformats", () => {
  const picker = read("components/upload/hero-combobox.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(picker, /cleanTagText\(/);
  assert.match(picker, /sameTag\(/);
  assert.match(picker, /heroForTagText\(/);
  assert.doesNotMatch(picker, /slugifyTag|toLowerCase|toUpperCase/, "nothing here changes capitalisation");
  const heroes = read("lib/heroes.ts");
  const label = heroes.slice(heroes.indexOf("export function tagLabel"));
  assert.doesNotMatch(heroes, /slugifyTag/);
  assert.doesNotMatch(label, /toUpperCase|toLowerCase|replace\(/, "the label is the stored text, never reformatted");
  assert.match(read("components/feed/discovery-rail.tsx"), /tagLabel\(hero\.id\)/);
});
