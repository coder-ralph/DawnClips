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

test("the Role ID chip: monospace value, copy icon, 'Copied' feedback, tooltip, no false success", () => {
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

test("the Role ID is a chip on the profile page and in Settings, and View your profile goes to the profile", () => {
  const profile = read("components/profile/profile-view.tsx");
  assert.match(profile, /<CopyChip label="Role ID" value=\{profile\.roleId\} title="Click to copy MLBB Role ID"/);
  assert.doesNotMatch(profile, /Role ID: <span/);
  const settings = read("components/settings/public-profile-section.tsx");
  assert.match(settings, /<CopyChip label="Role ID" value=\{profile\.roleId\}/);
  assert.match(settings, /href=\{`\/profile\/\$\{profile\.username\}`\}[^>]*>View your profile<\/Link>/);
  // The Zone ID stays private: only whether it is set is shown.
  assert.doesNotMatch(settings, /profile\.zoneId\}\s*<\/|\{profile\.zoneId\}/);
});
