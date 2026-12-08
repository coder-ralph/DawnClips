import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MENTION_POLICIES, mentionDeniedMessage, mentionPolicyOptions, normalizeMentionPolicy, parseDeniedMentions } from "../lib/mention-policy";
import { preferencesSchema } from "../lib/validations/settings";
import { withPostStatus } from "../lib/comment-posting";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the three choices, and anything else (or a row from before the setting) means Everyone", () => {
  assert.deepEqual([...MENTION_POLICIES], ["everyone", "following", "none"]);
  assert.deepEqual(mentionPolicyOptions.map((option) => option.value), ["everyone", "following", "none"]);
  assert.deepEqual(mentionPolicyOptions.map((option) => option.label), ["Everyone", "People you follow", "No one"]);
  for (const value of MENTION_POLICIES) assert.equal(normalizeMentionPolicy(value), value);
  for (const value of [undefined, null, "", "friends", 1, {}]) assert.equal(normalizeMentionPolicy(value), "everyone");
});

test("the message names who does not allow it, for one, two and three people", () => {
  assert.match(mentionDeniedMessage(["ana"]), /^@ana doesn't allow @mentions from you\./);
  assert.match(mentionDeniedMessage(["ana", "@ben"]), /^@ana and @ben don't allow @mentions from you\./);
  assert.match(mentionDeniedMessage(["ana", "ben", "cy"]), /^@ana, @ben and @cy don't allow @mentions from you\./);
  assert.match(mentionDeniedMessage([]), /doesn't allow @mentions from you/);
});

test("the database error is read back into usernames; other errors are not mistaken for it", () => {
  assert.deepEqual(parseDeniedMentions("mention not allowed: @Ana_1, @ben_2"), ["ana_1", "ben_2"]);
  assert.deepEqual(parseDeniedMentions("mention not allowed: @solo"), ["solo"]);
  assert.equal(parseDeniedMentions("not allowed"), null);
  assert.equal(parseDeniedMentions("invalid comment"), null);
});

test("the settings form accepts a mention choice, refuses any other, and may leave it out", () => {
  const base = { theme: "dark", language: "en" };
  assert.ok(preferencesSchema.safeParse(base).success, "a form from before the setting still saves");
  for (const value of MENTION_POLICIES) assert.ok(preferencesSchema.safeParse({ ...base, mentionPolicy: value }).success, value);
  assert.ok(!preferencesSchema.safeParse({ ...base, mentionPolicy: "friends" }).success);
  assert.ok(!preferencesSchema.safeParse({ ...base, mentionPolicy: "" }).success);
});

test("settings action saves the choice on its own and keeps every other setting saving without the column", () => {
  const action = read("app/(main)/settings/preferences-action.ts");
  assert.match(action, /mentionPolicy: formData\.get\("mentionPolicy"\) \?\? undefined/);
  assert.match(action, /update\(\{ mention_policy: input\.mentionPolicy \}\)\.eq\("profile_id", profile\.profile\.id\)/);
  assert.match(action, /"42703"[\s\S]*"PGRST204"[\s\S]*input\.mentionPolicy === "everyone"/);
  // The main update must not carry the new column, or one missing column would stop every setting from saving.
  const main = action.slice(action.indexOf('from("profile_settings").update({'), action.indexOf("}).eq(\"profile_id\", profile.profile.id);"));
  assert.doesNotMatch(main, /mention_policy/);
});

test("the Privacy section: every row has its description and Public / Private state, in one card, and a mention group", () => {
  const form = read("components/settings/preferences-form.tsx");
  const privacy = form.slice(form.indexOf('id="privacy"'), form.indexOf('id="playback"'));
  const rows: Array<[string, string, string]> = [
    ["showHighlights", "Highlights", "Your published MLBB gameplay clips"],
    ["showPosts", "Photo posts", "Your screenshots, builds, and match scoreboards"],
    ["showFollowing", "Following list", "Creators and players you follow"],
    ["showFollowers", "Follower list", "People who follow your profile"],
    ["showComments", "Comments", "Comments you've written, shown on your profile"],
    ["showLikes", "Likes", "Show clips and posts you've liked on your profile"],
  ];
  for (const [name, label, description] of rows) {
    assert.ok(privacy.includes(`<Switch {...flag("${name}")} label="${label}" description="${description}" trailing={visibility(flags.${name})} />`), label);
  }
  assert.equal(privacy.match(/divide-y rounded-xl border px-4/g)?.length, 2, "the toggle card, then the mention card");
  assert.match(form, /on \? "Public" : "Private"/);
  assert.doesNotMatch(form, /"Hidden"/);
  assert.match(privacy, /<legend[^>]*>Allow @mentions from<\/legend>/);
  assert.match(privacy, /they&apos;ll see that you don&apos;t allow @mentions from them/);
  assert.match(privacy, /type="radio"\s+name="mentionPolicy"/);
  assert.match(privacy, /defaultChecked=\{settings\.mentionPolicy === option\.value\}/);
  // The new setting is not one of the on/off flags: those are sent as checkboxes and tracked in state.
  assert.match(form, /type Flag = Exclude<keyof Settings, "theme" \| "language" \| "mentionPolicy">/);
  // The toggle logic is unchanged.
  assert.match(form, /onChange=\{onFormChange\}/);
});

test("Comments describes what it does: whether your written comments show on your profile", () => {
  // The per-clip "who can comment" choice is a different setting (clips.comments_mode); this one is the profile tab.
  assert.match(read("supabase/schema-phase23.sql"), /tab = 'comments' and not owner and not coalesce\(settings\.show_comments, true\)/);
});

test("the settings page reads the stored choice, and a row without it is Everyone", () => {
  assert.match(read("app/(main)/settings/page.tsx"), /mentionPolicy: normalizeMentionPolicy\(row\.mention_policy\)/);
});

test("the picker shows a person who does not allow it, but never writes them into the text", () => {
  const picker = read("components/social/use-mention-picker.ts");
  assert.match(picker, /followers: number \| null; canMention: boolean/);
  assert.match(picker, /if \(!trigger \|\| !person\.canMention\) return;/);
  const list = read("components/social/mention-suggestions.tsx");
  assert.match(list, /aria-disabled=\{person\.canMention \? undefined : true\}/);
  assert.match(list, /Doesn't allow @mentions/);
  const route = read("app/api/mentions/suggest/route.ts");
  assert.match(route, /canMention: person\.can_mention !== false/);
});

test("every route that saves text with @mentions answers a refusal with the message and the names", () => {
  const social = read("lib/social.ts");
  assert.match(social, /status: 422, error: mentionDeniedMessage\(denied\), code: "mention_not_allowed", handles: denied/);
  assert.ok(social.indexOf("parseDeniedMentions(message)") < social.indexOf('message.includes("not allowed")'), "checked before the generic 'not allowed'");
  const comments = read("app/api/clips/[id]/comments/route.ts");
  assert.equal(comments.match(/failureBody\(result\)/g)?.length, 3, "plain, media-not-retryable and the refusal");
  assert.ok(comments.indexOf('result.code === "mention_not_allowed"') < comments.lastIndexOf("discardUnattachedCommentImage(admin, ownerId, mediaId)"), "a refused comment keeps its uploaded photo");
  assert.match(read("app/api/comments/[id]/route.ts"), /failureBody\(result\)/);
  assert.match(read("app/api/clips/[id]/route.ts"), /failureBody\(result\)/);
});

test("uploading a clip or photo post checks the description first, and an unreachable check never blocks an upload", () => {
  for (const path of ["app/api/clips/upload/initiate/route.ts", "app/api/posts/upload/initiate/route.ts"]) {
    const route = read(path);
    assert.match(route, /refusedMentions\(supabase, parsed\.data\.description\)/, path);
    assert.ok(route.indexOf("refusedMentions(") < route.indexOf("consume_rate_limit"), `${path}: refused before the upload is counted`);
    assert.ok(route.indexOf("refusedMentions(") < route.indexOf(".insert("), `${path}: refused before anything is created`);
  }
  const guard = read("lib/mention-guard.ts");
  assert.match(guard, /rpc\("denied_mentions", \{ body: text \}\)/);
  assert.match(guard, /if \(error\) \{[\s\S]*return null;/);
  assert.match(guard, /status: 422/);
});

test("a refused comment waits on screen with Edit (its text goes back in the box) instead of Retry", () => {
  const section = read("components/social/comment-section.tsx");
  assert.match(section, /\.code === "mention_not_allowed"/);
  assert.match(section, /fail\(message, false, true\)/);
  assert.match(section, /comment\.post_refused \? editRefused\(comment\.id\) : retryPost\(comment\.id\)/);
  assert.match(section, /function editRefused/);
  const list = [{ id: "a" }, { id: "b" }];
  const refused = withPostStatus(list, "a", "failed", "nope", true);
  assert.deepEqual(refused[0], { id: "a", post_status: "failed", post_error: "nope", post_refused: true });
  assert.equal(refused[1], list[1]);
  assert.deepEqual(withPostStatus(refused, "a", "posting")[0], { id: "a", post_status: "posting" }, "sending again clears the refusal");
});

test("README explains the setting and tells the owner to run phase 27", () => {
  const readme = read("README.md");
  assert.match(readme, /### Who can @mention you/);
  assert.match(readme, /schema-phase27\.sql/);
});
