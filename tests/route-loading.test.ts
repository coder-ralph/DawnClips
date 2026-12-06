import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { addLoadingSignal, beginNavigation, endNavigation, isRouteLoading, startsNavigation, subscribeRouteLoading } from "../lib/route-progress";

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

test("lighter pages wait behind an invisible RouteLoading marker, not a spinner or a shimmering skeleton, and have no full-page loading.tsx", () => {
  for (const file of lighter) {
    const source = read(file);
    assert.match(source, /<RouteLoading/, `${file} uses RouteLoading`);
    assert.doesNotMatch(source, /QuietLoader/, `${file} has no spinner`);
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

test("RouteLoading draws nothing visible, and tells the progress bar while it is on screen", () => {
  const marker = read("components/ui/route-loading.tsx");
  assert.match(marker, /"use client"/);
  assert.match(marker, /useEffect\(\(\) => addLoadingSignal\(\), \[\]\)/);
  assert.match(marker, /role="status"/);
  assert.doesNotMatch(marker, /Loader2|animate-spin|className="[^"]*skeleton/, "no spinner, no shimmer");
  assert.ok(!exists("components/ui/quiet-loader.tsx"), "the spinner component is gone");
  assert.doesNotMatch(read("app/globals.css"), /quiet-loader/);
});

test("the top progress bar is gold, thin, desktop only, on top, click-through and hidden from screen readers", () => {
  const bar = read("components/layout/route-progress.tsx");
  assert.match(bar, /pointer-events-none fixed inset-x-0 top-0 z-\[60\] hidden h-\[1.5px\] md:block/);
  assert.match(bar, /bg-accent/);
  assert.match(bar, /aria-hidden="true"/);
  // Starts on a link click, ends when the new address is there and the page has its data; quick pages never show it.
  assert.match(bar, /beginNavigation\(\)/);
  assert.match(bar, /endNavigation\(\)/);
  assert.match(bar, /SHOW_AFTER_MS = 120/);
  assert.match(bar, /useSyncExternalStore\(subscribeRouteLoading, isRouteLoading/);
  // It sits in the shell (one bar for every page), inside Suspense because it reads the search params.
  assert.match(read("components/layout/app-shell.tsx"), /<Suspense fallback=\{null\}>\s*<RouteProgress \/>\s*<\/Suspense>/);
  // The accent colour is the same gold as the New clip button.
  assert.match(read("app/globals.css"), /--accent: #e8a838;/);
  assert.match(read("components/layout/app-shell.tsx"), /buttonClasses\(\{ size: "icon"/);
  assert.match(read("components/ui/button.tsx"), /bg-accent/);
});

test("route progress: on while a link was clicked or a page is waiting, off when both are done", () => {
  let calls = 0;
  const off = subscribeRouteLoading(() => { calls += 1; });
  assert.equal(isRouteLoading(), false);
  beginNavigation();
  assert.equal(isRouteLoading(), true);
  const done = addLoadingSignal();
  endNavigation();
  assert.equal(isRouteLoading(), true, "still loading: the page is waiting for its data");
  done();
  done(); // saying it twice changes nothing
  assert.equal(isRouteLoading(), false);
  const first = addLoadingSignal();
  const second = addLoadingSignal();
  first();
  assert.equal(isRouteLoading(), true, "two waiting parts: on until both are done");
  second();
  assert.equal(isRouteLoading(), false);
  assert.ok(calls >= 6);
  off();
});

test("only a plain click on a link to another page of the app starts the bar", () => {
  const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  const here = { href: "https://dawnclips.vercel.app/explore" };
  const link = (href: string, extra = {}) => ({ href, attributeHref: href.replace("https://dawnclips.vercel.app", ""), ...extra });
  assert.equal(startsNavigation(link("https://dawnclips.vercel.app/settings"), plain, here), true);
  assert.equal(startsNavigation(link("https://dawnclips.vercel.app/explore?q=lesley"), plain, here), true, "a different search is a navigation");
  assert.equal(startsNavigation(link("https://dawnclips.vercel.app/explore"), plain, here), false, "the page that is open");
  assert.equal(startsNavigation({ href: "https://dawnclips.vercel.app/explore#top", attributeHref: "#top" }, plain, here), false, "a #hash");
  assert.equal(startsNavigation(link("https://example.com/"), plain, here), false, "another site");
  assert.equal(startsNavigation(link("https://dawnclips.vercel.app/settings", { target: "_blank" }), plain, here), false);
  assert.equal(startsNavigation(link("https://dawnclips.vercel.app/settings", { download: true }), plain, here), false);
  assert.equal(startsNavigation(link("https://dawnclips.vercel.app/settings"), { ...plain, metaKey: true }, here), false, "cmd-click opens a tab");
  assert.equal(startsNavigation(link("https://dawnclips.vercel.app/settings"), { ...plain, button: 1 }, here), false, "middle click");
  assert.equal(startsNavigation(link("not a url"), plain, here), false);
});

test("Home and Explore keep their shimmer skeletons", () => {
  assert.match(read("app/(main)/page.tsx"), /<FeedSkeleton \/>/);
  assert.match(read("app/(main)/page.tsx"), /DiscoveryRailSkeleton/);
  const explore = read("app/(main)/explore/loading.tsx");
  assert.match(explore, /Skeleton/);
  assert.match(explore, /<PageHeader title="Explore" \/>/);
  assert.match(read("app/(main)/explore/page.tsx"), /FeedSkeleton/);
});
