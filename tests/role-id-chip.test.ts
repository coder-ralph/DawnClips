import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { copyText } from "../lib/copy-text";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const g = globalThis as Record<string, unknown>;

async function withGlobals(values: Record<string, unknown>, run: () => Promise<void>) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try {
    await run();
  } finally {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete g[key];
    }
  }
}

test("copyText uses the Clipboard API and reports success", async () => {
  const written: string[] = [];
  await withGlobals({ navigator: { clipboard: { writeText: async (text: string) => void written.push(text) } }, document: undefined }, async () => {
    assert.equal(await copyText("257763679"), true);
  });
  assert.deepEqual(written, ["257763679"]);
});

test("copyText says false, and does not throw, when the browser refuses and there is no fallback", async () => {
  await withGlobals({ navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } }, document: undefined }, async () => {
    assert.equal(await copyText("1"), false);
  });
  await withGlobals({ navigator: {}, document: undefined }, async () => {
    assert.equal(await copyText("1"), false);
  });
});

test("copyText falls back to a hidden textarea, and always removes it", async () => {
  for (const accepted of [true, false]) {
    const calls: string[] = [];
    const field = {
      value: "",
      style: {} as Record<string, string>,
      setAttribute: () => calls.push("attr"),
      select: () => calls.push("select"),
      setSelectionRange: () => calls.push("range"),
      remove: () => calls.push("remove"),
    };
    const document = {
      createElement: () => field,
      body: { appendChild: () => calls.push("append") },
      execCommand: (command: string) => {
        calls.push(`exec:${command}`);
        return accepted;
      },
    };
    await withGlobals({ navigator: { clipboard: { writeText: async () => { throw new Error("blocked"); } } }, document }, async () => {
      assert.equal(await copyText("257763679"), accepted);
    });
    assert.equal(field.value, "257763679");
    assert.ok(calls.includes("exec:copy"));
    assert.equal(calls.at(-1), "remove", "the textarea is removed in every case");
  }
});

test("the Game ID chip: monospace value, copy icon, 'Copied' feedback, tooltip, no false success", () => {
  const chip = read("components/ui/copy-chip.tsx");
  assert.match(chip, /font-mono/);
  assert.match(chip, /<Copy aria-hidden/);
  assert.match(chip, /<Check aria-hidden/);
  assert.match(chip, /Copied/);
  assert.match(chip, /role="status"/);
  assert.match(chip, /title=\{title\}/);
  // "Copied" is only set after copyText said it worked.
  assert.ok(chip.indexOf("if (!ok)") < chip.indexOf("setCopied(true)"));
  assert.match(chip, /if \(timer\.current\) clearTimeout\(timer\.current\)/);
});

test("the Game ID sits inline (no box) on the profile page and is a chip in Settings; Settings has Edit profile and a chip-styled View profile", () => {
  const profile = read("components/profile/profile-view.tsx");
  assert.match(profile, /<CopyChip variant="inline" label="Game ID" value=\{profile\.roleId\} title="Click to copy MLBB Game ID"/);
  assert.doesNotMatch(profile, /Role ID|Game ID: <span/);
  // The inline version has no border or background of its own, only a small icon button.
  const copy = read("components/ui/copy-chip.tsx");
  const inline = copy.slice(copy.indexOf('if (variant === "inline")'), copy.indexOf("return (", copy.indexOf('if (variant === "inline")') + 40) + 1);
  assert.ok(inline.includes("tabular-nums text-foreground") && inline.includes("h-6") && !/\bborder\b/.test(inline.replace(/focus-visible:outline-[^"]*/g, "")), "no border box in the inline version");
  assert.doesNotMatch(inline, /chipAction|chipStatic|font-mono/);
  assert.match(copy, /variant = "chip"/, "Settings keeps the bordered chip by default");
  const settings = read("components/settings/public-profile-section.tsx");
  assert.match(settings, /<CopyChip label="Game ID" value=\{profile\.roleId\} title="Click to copy MLBB Game ID" \/>/);
  assert.doesNotMatch(settings, /variant="inline"/);
  assert.match(settings, /Game ID: <span className="font-mono text-accent-text">Not set/);
  // The label is "View profile" again, it goes to the person's own profile, and it shares the chips' look.
  assert.match(settings, /href=\{`\/profile\/\$\{profile\.username\}`\} className=\{chipLink\}>View profile<\/Link>/);
  assert.doesNotMatch(settings, /View your profile/);
  const style = read("components/ui/chip-style.ts");
  const surface = /const surface = "([^"]+)"/.exec(style)?.[1];
  assert.ok(surface && surface.includes("border") && surface.includes("bg-hover/40"));
  for (const name of ["chipStatic", "chipAction", "chipLink"]) assert.ok(style.includes(`export const ${name} =`), name);
  assert.equal([...style.matchAll(/\$\{surface\}/g)].length >= 2, true, "chips and the link share one surface");
  assert.match(read("components/ui/copy-chip.tsx"), /className=\{chipAction\}/);
  // Both ID chips are shown, and the Zone ID number is never printed (only whether it is set).
  assert.match(settings, /Zone ID:/);
  assert.doesNotMatch(settings, /\{profile\.zoneId\}/);
  assert.match(settings, /Set \(private\)/);
  assert.match(settings, /triggerClassName=\{editButton\}/);
});

test("profile photos open full screen, on the profile page and in Settings, for your own and other people's", () => {
  const viewer = read("components/ui/avatar-viewer.tsx");
  assert.match(viewer, /if \(!src\) return <Avatar/, "no photo, nothing to open");
  assert.match(viewer, /<button[^>]*\stype="button"/);
  assert.match(viewer, /aria-label=\{`View \$\{name\}'s profile photo`\}/);
  assert.match(viewer, /<ImageLightbox\s+src=\{src\}\s+alt=\{`\$\{name\}'s profile photo`\}\s+round\s+onClose=/);
  assert.match(viewer, /trigger\.current\?\.focus\(\)/, "focus goes back to the photo");
  // ProfileView renders for everyone's profile, own or not, so one change covers both.
  assert.match(read("components/profile/profile-view.tsx"), /<AvatarViewer src=\{profile\.avatarUrl\} name=\{profile\.displayName\} size=\{80\}/);
  assert.match(read("components/settings/public-profile-section.tsx"), /<AvatarViewer src=\{profile\.avatarUrl\}/);
  const box = read("components/ui/image-lightbox.tsx");
  assert.match(box, /fixed right-3 top-3/, "the close button is at the top right for photos and profile photos alike");
  assert.doesNotMatch(box, /left-3/);
  assert.match(box, /rounded-full object-cover/);
  assert.match(box, /onCancel=/, "Escape closes it");
});
