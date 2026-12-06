import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));

const lighter = [
  "app/(main)/notifications/page.tsx",
  "app/(main)/saved/page.tsx",
  "app/(main)/profile/[id]/page.tsx",
  "app/(main)/profile/page.tsx",
  "app/(main)/settings/page.tsx",
  "app/(main)/settings/[list]/page.tsx",
  "app/(main)/explore/players/page.tsx",
  "app/(main)/upload/page.tsx",
  "app/(main)/moderation/page.tsx",
];

test("lighter pages wait behind a quiet loader, not a shimmering skeleton, and have no full-page loading.tsx", () => {
  for (const file of lighter) {
    const source = read(file);
    assert.match(source, /<QuietLoader/, `${file} uses the quiet loader`);
    assert.doesNotMatch(source, /Skeleton|className="skeleton|skeleton /, `${file} has no shimmer`);
    assert.match(source, /<Suspense/, `${file} streams its data behind Suspense`);
  }
  for (const route of ["notifications", "saved", "settings", "profile/[id]", "explore/players", "upload", "moderation"]) {
    assert.ok(!exists(`app/(main)/${route}/loading.tsx`), `${route} has no loading.tsx that replaces the whole page`);
  }
});

test("the page header is drawn at once, outside the part that waits", () => {
  const notifications = read("app/(main)/notifications/page.tsx");
  assert.match(notifications, /fallback=\{\s*<>\s*<PageHeader title="Notifications" \/>/);
  const settings = read("app/(main)/settings/page.tsx");
  assert.match(settings, /<SettingsFrame header=\{<PageHeader title="Settings" \/>\}>/);
  assert.match(read("app/(main)/saved/page.tsx"), /<PageHeader title="Saved" \/>\s*<Suspense/);
  assert.match(read("app/(main)/explore/players/page.tsx"), /<PageHeader title="Discover players"[\s\S]*?\/>\s*<Suspense/);
  assert.match(read("app/(main)/upload/page.tsx"), /<PageHeader title="New clip" \/>\s*<Suspense/);
  assert.match(read("app/(main)/moderation/page.tsx"), /<PageHeader title="Moderation"[^>]*\/>\s*<Suspense/);
  // Nothing at the top of these pages reads data, so the header can be part of the prefetched shell.
  for (const file of ["app/(main)/notifications/page.tsx", "app/(main)/upload/page.tsx", "app/(main)/moderation/page.tsx"]) {
    const page = read(file).slice(read(file).indexOf("export default function"));
    assert.doesNotMatch(page, /await /, `${file}: the default export does not wait for anything`);
  }
});

test("the settings loading state uses the same frame as the page, so nothing shifts", () => {
  const settings = read("app/(main)/settings/page.tsx");
  assert.equal((settings.match(/<SettingsFrame/g) ?? []).length, 2);
  assert.match(settings, /w-\[200px\] shrink-0 py-5 lg:block/);
});

test("the quiet loader waits 300ms before it appears, stays silent for screen readers and respects reduced motion", () => {
  const loader = read("components/ui/quiet-loader.tsx");
  assert.match(loader, /role="status"/);
  assert.match(loader, /aria-hidden="true"/);
  assert.match(loader, /quiet-loader/);
  const css = read("app/globals.css");
  assert.match(css, /\.quiet-loader \{\s*animation: quiet-loader-in 200ms ease-out 300ms both;/);
  // The reduced-motion rule shortens every animation to ~0ms, so the fade is instant and the spinner is still.
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\*,/);
});

test("Home and Explore keep their shimmer skeletons", () => {
  assert.match(read("app/(main)/page.tsx"), /<FeedSkeleton \/>/);
  assert.match(read("app/(main)/page.tsx"), /DiscoveryRailSkeleton/);
  const explore = read("app/(main)/explore/loading.tsx");
  assert.match(explore, /Skeleton/);
  assert.match(explore, /<PageHeader title="Explore" \/>/);
  assert.match(read("app/(main)/explore/page.tsx"), /FeedSkeleton/);
});
