import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("a post's menu says Mute, Restrict, Unfollow and Block without the author's @name", () => {
  const menu = read("components/feed/clip-menu.tsx");
  assert.match(menu, /muteRestrictItems\(username, relationship, actions, true, \{ named: false \}\)/);
  assert.match(menu, /label: "Unfollow"/);
  assert.match(menu, /label: relationship\.blocked \? "Unblock" : "Block"/);
  assert.doesNotMatch(menu, /label: `[^`]*\$\{username\}/, "no menu label of a post carries the @name");
});

test("the actions behind those labels are unchanged, and a profile's menu still names the person", () => {
  const menu = read("components/feed/clip-menu.tsx");
  assert.match(menu, /onSelect: \(\) => void actions\.unfollow\(\)/);
  assert.match(menu, /onSelect: \(\) => setDialog\("block"\)/);
  const actions = read("components/social/relationship-actions.tsx");
  assert.match(actions, /\{ named = true \}: \{ named\?: boolean \} = \{\}/, "named by default");
  assert.match(actions, /onSelect: \(\) => void actions\.setMuted\(!relationship\.muted\)/);
  assert.match(actions, /onSelect: \(\) => void actions\.setRestricted\(!relationship\.restricted\)/);
  assert.match(actions, /toast\(`Unfollowed \$\{handle\}`\)/, "the confirmation still says who");
  assert.match(read("components/profile/profile-menu.tsx"), /`Block @\$\{profile\.username\}`/);
});

test("the player is its own stacking context, so its corner speaker cannot paint over a sticky header", () => {
  // The speaker is z-10 inside the player; the pages' sticky headers (For you, the Explore search, the profile tabs) are
  // also z-10 but earlier in the page, so without `isolate` the speaker was drawn over them while its video scrolled up.
  const player = read("components/video/video-player.tsx");
  assert.match(player, /"group relative isolate overflow-hidden bg-black/);
  assert.match(player, /absolute right-2 top-2 z-10 h-8 w-8/, "the speaker itself is unchanged");
  for (const path of ["components/ui/page-container.tsx", "components/profile/profile-tabs.tsx", "app/(main)/explore/page.tsx"]) {
    assert.match(read(path), /sticky [^"]*z-10/, `${path} keeps its sticky z-10 header`);
  }
});
