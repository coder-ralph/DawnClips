import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { R2_USAGE_TAG, adminSections } from "../config/admin";
import { mergeActivity } from "../lib/admin/activity-merge";
import { allowanceBytes, formatAllowance, formatBytes, formatCount, usedShare } from "../lib/admin/format";
import { systemStatus } from "../lib/admin/health";
import { isAdminPath, isOwner, parseOwnerId } from "../lib/admin/owner";
import { MAX_LISTING_PAGES, prefixOf, summarizeListing, type ListedPage } from "../lib/admin/usage";

const root = new URL("../", import.meta.url).pathname;
const read = (path: string) => readFileSync(join(root, path), "utf8");
function walk(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(join(root, path)).isDirectory() ? walk(path) : [path];
  });
}

const OWNER = "user_2abcDEF123ghiJKL456mnoPQR78";

describe("owner-only rule", () => {
  test("only the exact configured Clerk user ID is the owner", () => {
    assert.equal(isOwner(OWNER, OWNER), true);
    assert.equal(isOwner(OWNER, `  ${OWNER}\n`), true, "surrounding whitespace in the variable is ignored");
    assert.equal(isOwner("user_2abcDEF123ghiJKL456mnoPQR79", OWNER), false);
    assert.equal(isOwner(OWNER.toLowerCase(), OWNER), false, "case matters");
    assert.equal(isOwner(`${OWNER}x`, OWNER), false);
    assert.equal(isOwner(OWNER.slice(0, -1), OWNER), false);
  });
  test("it fails closed: a missing, empty, malformed, wildcard or list value authorizes nobody", () => {
    for (const bad of [undefined, null, "", "   ", "*", "user_", "admin", OWNER.replace("user_", ""), `${OWNER},user_2zzzzzzzzzzzzzzzzzzzzzzzzzzz`, `${OWNER} ${OWNER}`, "user_short"]) {
      assert.equal(parseOwnerId(bad), null, String(bad));
      assert.equal(isOwner(OWNER, bad), false, `owner id ${String(bad)} must authorize nobody`);
      assert.equal(isOwner("*", bad), false);
      assert.equal(isOwner(bad as string | null, bad), false, "even when both sides are the same bad value");
    }
  });
  test("a signed-out visitor is never the owner", () => {
    assert.equal(isOwner(null, OWNER), false);
    assert.equal(isOwner(undefined, OWNER), false);
    assert.equal(isOwner("", OWNER), false);
  });
});

describe("sizes and allowance", () => {
  test("bytes are shown in decimal units", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(999), "999 B");
    assert.equal(formatBytes(1000), "1.00 KB");
    assert.equal(formatBytes(287_450_000), "287.45 MB");
    assert.equal(formatBytes(9_710_000_000), "9.71 GB");
    assert.equal(formatBytes(-1), "—");
    assert.equal(formatBytes(Number.NaN), "—");
    assert.equal(formatCount(1204), "1,204");
  });
  test("the allowance is configurable and falls back to 10 GB for anything unusable", () => {
    assert.equal(allowanceBytes(undefined), 10_000_000_000);
    assert.equal(allowanceBytes(""), 10_000_000_000);
    assert.equal(allowanceBytes("abc"), 10_000_000_000);
    assert.equal(allowanceBytes("-5"), 10_000_000_000);
    assert.equal(allowanceBytes("0"), 10_000_000_000);
    assert.equal(allowanceBytes("1e12"), 10_000_000_000);
    assert.equal(allowanceBytes("25"), 25_000_000_000);
    assert.equal(allowanceBytes("0.5"), 500_000_000);
    assert.equal(formatAllowance(10_000_000_000), "10 GB");
    assert.equal(formatAllowance(500_000_000), "0.50 GB");
    assert.doesNotMatch(read("lib/admin/format.ts").replace(/DEFAULT_ALLOWANCE_GB = 10/, ""), /\b10 ?GB\b/, "the default exists in one place");
  });
  test("share used, remaining, level and bar", () => {
    const small = usedShare(287_450_000, 10_000_000_000);
    assert.equal(small.label, "2.9%");
    assert.equal(small.level, "within");
    assert.equal(small.remainingBytes, 9_712_550_000);
    assert.equal(usedShare(0, 10_000_000_000).barPercent, 0);
    assert.equal(usedShare(1000, 10_000_000_000).label, "<0.1%");
    assert.equal(usedShare(1000, 10_000_000_000).barPercent, 1, "anything stored stays visible");
    assert.equal(usedShare(8_000_000_000, 10_000_000_000).level, "approaching");
    const over = usedShare(12_000_000_000, 10_000_000_000);
    assert.deepEqual([over.level, over.remainingBytes, over.barPercent], ["over", 0, 100]);
  });
});

describe("summing a bucket listing", () => {
  const page = (keys: Array<[string, number]>, next: string | null): ListedPage => ({ objects: keys.map(([key, size]) => ({ key, size })), next });
  test("folders are told apart by the first path segment, and anything else is 'other'", () => {
    assert.equal(prefixOf("clips/u/c.mp4"), "clips");
    assert.equal(prefixOf("posts/o/p/m.jpg"), "posts");
    assert.equal(prefixOf("comment-images/o/m.png"), "comment-images");
    assert.equal(prefixOf("clipsx/u/c.mp4"), "other");
    assert.equal(prefixOf("clips"), "other");
    assert.equal(prefixOf("misc/a"), "other");
    assert.equal(prefixOf(""), "other");
  });
  test("follows every page and adds everything up, by folder", async () => {
    const pages: Record<string, ListedPage> = {
      first: page([["clips/a/1.mp4", 100], ["clips/a/1.jpg", 10]], "t2"),
      t2: page([["posts/a/p/m.jpg", 50], ["comment-images/a/m.png", 5]], "t3"),
      t3: page([["stray.txt", 1], ["clips/b/2.mp4", 200]], null),
    };
    const seen: Array<string | null> = [];
    const usage = await summarizeListing(async (token) => {
      seen.push(token);
      return pages[token ?? "first"];
    });
    assert.deepEqual(seen, [null, "t2", "t3"], "each page asks for the token the previous one returned");
    assert.equal(usage.complete, true);
    assert.equal(usage.pages, 3);
    assert.equal(usage.objectCount, 6);
    assert.equal(usage.totalBytes, 366);
    assert.deepEqual(usage.byPrefix.clips, { objects: 3, bytes: 310 });
    assert.deepEqual(usage.byPrefix.posts, { objects: 1, bytes: 50 });
    assert.deepEqual(usage.byPrefix["comment-images"], { objects: 1, bytes: 5 });
    assert.deepEqual(usage.byPrefix.other, { objects: 1, bytes: 1 });
    const parts = Object.values(usage.byPrefix);
    assert.equal(parts.reduce((sum, item) => sum + item.bytes, 0), usage.totalBytes);
    assert.equal(parts.reduce((sum, item) => sum + item.objects, 0), usage.objectCount);
  });
  test("an empty bucket is a complete result of zero", async () => {
    const usage = await summarizeListing(async () => page([], null));
    assert.deepEqual([usage.complete, usage.objectCount, usage.totalBytes], [true, 0, 0]);
  });
  test("reaching the page limit is reported as incomplete, never as a total", async () => {
    let calls = 0;
    const usage = await summarizeListing(async () => { calls += 1; return page([["clips/a/x.mp4", 10]], `t${calls}`); }, { maxPages: 4 });
    assert.equal(calls, 4);
    assert.equal(usage.complete, false);
    assert.equal(usage.objectCount, 4);
    assert.ok(MAX_LISTING_PAGES >= 100, "the default limit is generous enough for a small bucket");
  });
  test("reaching the time limit is reported as incomplete", async () => {
    let clock = 0;
    let calls = 0;
    const usage = await summarizeListing(async () => { calls += 1; clock += 10_000; return page([["clips/a/x.mp4", 1]], `t${calls}`); }, { maxMs: 25_000, now: () => clock });
    assert.equal(usage.complete, false);
    assert.equal(calls, 3);
  });
  test("a final page right at the limit is still complete", async () => {
    let calls = 0;
    const usage = await summarizeListing(async () => { calls += 1; return page([], calls < 3 ? `t${calls}` : null); }, { maxPages: 3 });
    assert.equal(usage.complete, true);
  });
  test("odd sizes count as zero and an error is not swallowed", async () => {
    const usage = await summarizeListing(async () => page([["clips/a/x", Number.NaN], ["clips/a/y", -5], ["clips/a/z", 7]], null));
    assert.equal(usage.totalBytes, 7);
    await assert.rejects(summarizeListing(async () => { throw new Error("AccessDenied"); }), /AccessDenied/);
  });
});

describe("status wording", () => {
  test("operational is only claimed for the monitored services, and only when all succeeded", () => {
    const ok = systemStatus({ database: "ok", storage: "ok" });
    assert.deepEqual([ok.level, ok.label, ok.issues], ["operational", "All monitored services operational", []]);
    for (const [database, storage] of [["failed", "ok"], ["ok", "failed"], ["unconfigured", "ok"], ["failed", "failed"]] as const) {
      const status = systemStatus({ database, storage });
      assert.equal(status.level, "degraded");
      assert.notEqual(status.label, ok.label);
      assert.ok(status.issues.length > 0);
    }
    const unconfigured = systemStatus({ database: "ok", storage: "unconfigured" });
    assert.deepEqual([unconfigured.level, unconfigured.label], ["attention", "Storage not configured"]);
    assert.doesNotMatch(read("lib/admin/health.ts"), /System operational/);
  });
});

describe("recent activity", () => {
  test("merges three tables newest first, with real links and no links to private content", () => {
    const items = mergeActivity(
      [{ id: "u1", username: "nora", at: "2026-01-01T10:00:00Z" }],
      [
        { id: "c1", kind: "video", visibility: "public", username: "max", at: "2026-01-01T12:00:00Z" },
        { id: "p1", kind: "photo", visibility: "unlisted", username: "zed", at: "2026-01-01T11:00:00Z" },
        { id: "c2", kind: "video", visibility: "private", username: "eve", at: "2026-01-01T09:00:00Z" },
      ],
      10,
    );
    assert.deepEqual(items.map((item) => [item.title, item.href]), [
      ["New clip uploaded", "/clip/c1"],
      ["Photo post published", "/post/p1"],
      ["New user registered", "/profile/nora"],
      ["New clip uploaded", null],
    ]);
  });
  test("is limited, and rows with an unusable time are left out rather than shown with a made-up one", () => {
    const users = Array.from({ length: 12 }, (_, index) => ({ id: `u${index}`, username: `n${index}`, at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString() }));
    assert.equal(mergeActivity(users, [], 5).length, 5);
    assert.equal(mergeActivity(users, [], 5)[0].key, "user:u11");
    assert.deepEqual(mergeActivity([{ id: "x", username: "x", at: "not a date" }], [], 5), []);
  });
});

describe("the admin area is owner-only on the server", () => {
  const sources = [...walk("app/admin"), ...walk("components/admin"), ...walk("lib/admin"), "config/admin.ts"];
  const clientFiles = sources.filter((path) => /^\s*"use client";/m.test(read(path)));

  test("one owner check, from the server session, compared with ADMIN_USER_ID", () => {
    const auth = read("lib/admin/auth.ts");
    assert.match(auth, /^import "server-only";/m);
    assert.match(auth, /isOwner\(userId, process\.env\.ADMIN_USER_ID\)/);
    assert.match(auth, /await auth\(\)/);
    for (const path of sources) assert.doesNotMatch(read(path), /NEXT_PUBLIC_ADMIN|NEXT_PUBLIC_.*OWNER/, path);
  });
  test("every data function checks the owner itself before it touches a database or the bucket", () => {
    for (const path of ["lib/admin/stats.ts", "lib/admin/activity.ts", "lib/admin/r2-usage.ts"]) {
      const source = read(path);
      assert.match(source, /^import "server-only";/m, path);
      const check = source.indexOf("await assertOwner()");
      assert.ok(check > 0, `${path} checks the owner`);
      for (const use of ["createAdminSupabaseClient()", "listBucketUsage()", "r2Configured()"]) {
        const at = source.indexOf(use, check);
        const first = source.indexOf(use);
        if (first >= 0 && !source.slice(first - 40, first).includes("function")) assert.ok(at >= 0 && at > check, `${path}: ${use} only after the owner check`);
      }
    }
  });
  test("every page section checks the owner itself, so nothing relies on the layout", () => {
    for (const path of ["components/admin/stat-cards.tsx", "components/admin/r2-card.tsx", "components/admin/recent-activity.tsx", "components/admin/status-pill.tsx"]) {
      const source = read(path);
      assert.match(source, /export async function/, path);
      const loader = source.search(/get(OverviewStats|R2Usage|RecentActivity)\(\)/);
      assert.ok(source.indexOf("await ownerOrNotFound()") > 0 && source.indexOf("await ownerOrNotFound()") < loader, `${path} checks first`);
    }
  });
  test("the layout sends the signed-out to sign in, shows non-owners 'not found', and is not indexable", () => {
    const layout = read("app/admin/layout.tsx");
    assert.match(layout, /if \(!userId\) redirect\(`\/sign-in\?redirect_url=/);
    assert.match(layout, /error instanceof AdminAccessError\) notFound\(\)/);
    assert.match(layout, /robots: \{ index: false, follow: false \}/);
    assert.match(read("app/robots.ts"), /"\/admin"/);
  });
  test("the Server Action refuses everyone but the owner on its own, and limits how often it lists the bucket", () => {
    const action = read("app/admin/actions.ts");
    assert.match(action, /^"use server";/);
    assert.ok(action.indexOf("await assertOwner()") < action.indexOf("getR2Usage()"));
    assert.ok(action.indexOf("await assertOwner()") < action.indexOf("updateTag("));
    assert.match(action, /R2_REFRESH_COOLDOWN_SECONDS/);
    assert.match(action, /Not allowed\./);
    assert.equal((action.match(/export async function/g) ?? []).length, 1, "one action, nothing else exposed");
  });
  test("there is no admin API route: nothing public to reach", () => {
    assert.throws(() => statSync(join(root, "app/api/admin")));
  });
  test("browser code never imports server code, credentials or the bucket client", () => {
    assert.ok(clientFiles.length >= 3);
    for (const path of clientFiles) {
      const source = read(path);
      assert.doesNotMatch(source, /@\/lib\/(r2|supabase\/admin|admin\/(auth|stats|activity|r2-usage))|server-only|SERVICE_ROLE|R2_SECRET|process\.env/, path);
    }
  });
  test("the service-role client and the bucket are only used by server-only modules", () => {
    for (const path of walk("lib/admin").concat(walk("components/admin"), walk("app/admin"))) {
      const source = read(path);
      if (/createAdminSupabaseClient|listObjectsPage/.test(source)) assert.match(source, /^import "server-only";/m, path);
    }
    assert.match(read("lib/supabase/admin.ts"), /^import "server-only";/m);
  });
});

describe("storage figures are cached, configurable and honest", () => {
  test("one cached listing, tagged for the refresh, never given request data, and failures are not cached", () => {
    const source = read("lib/admin/r2-usage.ts");
    assert.match(source, /async function listBucketUsage\(\)/, "takes no arguments");
    assert.match(source, /"use cache";\s*\n\s*cacheLife\(\{ stale: 60, revalidate: 3600, expire: 86400 \}\);\s*\n\s*cacheTag\(R2_USAGE_TAG\)/);
    assert.equal(R2_USAGE_TAG, "admin-r2-usage");
    assert.match(read("config/admin.ts"), /R2_USAGE_CACHE_SECONDS = 3600/);
    const cached = source.slice(source.indexOf("async function listBucketUsage"), source.indexOf("async function storedUsage"));
    assert.doesNotMatch(cached, /auth\(|headers\(|cookies\(|catch/, "no request data inside, and nothing swallows the error");
  });
  test("the card marks a partial listing in the size, the share, the remaining amount and the object count", () => {
    const card = read("components/admin/r2-card.tsx");
    assert.match(card, /Partial result/);
    assert.match(card, /partial \? "≥ " : ""\}\{formatCount\(usage\.objectCount\)/);
    assert.match(card, /partial \? <span[^>]*>≥<\/span> : null/);
    assert.match(card, /partial \? "≤ " : ""\}\{formatBytes\(share\.remainingBytes\)/);
    assert.match(card, /lower\s+bounds, not totals/);
    assert.match(card, /GB-month usage/);
    assert.match(card, /Unavailable/);
    const gbMonth = card.match(/<Row label="GB-month usage">[^]*?<\/Row>/)?.[0] ?? "";
    assert.ok(gbMonth.includes("Unavailable") && !/format|usage\./.test(gbMonth.replace("usage", "")), "current size is never labelled as GB-month usage");
  });
  test("the allowance comes from one setting, documented, with no admin value in the example file's public section", () => {
    assert.match(read("lib/admin/storage-monitor.ts"), /allowanceBytes\(process\.env\.R2_FREE_ALLOWANCE_GB\)/);
    const env = read(".env.example");
    assert.match(env, /^ADMIN_USER_ID=$/m);
    assert.match(env, /^R2_FREE_ALLOWANCE_GB=$/m);
    assert.doesNotMatch(env, /NEXT_PUBLIC_ADMIN/);
  });
});

describe("overview data", () => {
  test("each count is its own request, run together, so one failure stays on its own card", () => {
    const source = read("lib/admin/stats.ts");
    assert.match(source, /Promise\.all\(\[/);
    assert.equal((source.match(/count\(admin\.from\(/g) ?? []).length, 4);
    assert.equal((source.match(/count: "exact", head: true/g) ?? []).length, 1, "head requests: no rows are fetched");
    assert.match(source, /"deletion_status", "deleted"/);
    assert.match(source, /eq\("kind", "video"\)\.eq\("status", "published"\)/);
    assert.match(source, /eq\("kind", "photo"\)\.eq\("status", "published"\)/);
    assert.match(source, /is\("deleted_at", null\)/);
    assert.doesNotMatch(source, /\.select\("\*"/);
    const cards = read("components/admin/stat-cards.tsx");
    assert.match(cards, /Could not load/);
    assert.doesNotMatch(cards, /\?\? 0|\|\| 0/, "a failed count is never shown as 0");
  });
  test("the sections stream independently, and activity asks its two sources together", () => {
    const page = read("app/admin/page.tsx");
    assert.equal((page.match(/<Suspense/g) ?? []).length, 4);
    assert.match(read("lib/admin/activity.ts"), /Promise\.all\(\[/);
    assert.match(read("components/admin/status-pill.tsx"), /Promise\.all\(\[getOverviewStats\(\), getR2Usage\(\)\]\)/);
  });
  test("navigation lists only pages that exist, and does not show itself for a single section", () => {
    assert.deepEqual(adminSections.map((section) => section.href), ["/admin"]);
    for (const section of adminSections) assert.ok(statSync(join(root, `app${section.href}/page.tsx`)).isFile(), section.href);
    assert.match(read("components/admin/admin-nav.tsx"), /adminSections\.length < 2\) return null/);
  });
});

describe("edge gate (proxy.ts)", () => {
  test("covers /admin and below, and nothing that only looks like it", () => {
    assert.equal(isAdminPath("/admin"), true);
    assert.equal(isAdminPath("/admin/anything"), true);
    for (const path of ["/", "/administrator", "/admins", "/x/admin", "/Admin"]) assert.equal(isAdminPath(path), false, path);
  });
  test("signed-out visitors are redirected, non-owners get a rewrite to a missing path, and the owner rule is the shared one", () => {
    const proxy = read("proxy.ts");
    assert.match(proxy, /isAdminPath\(req\.nextUrl\.pathname\)/);
    assert.match(proxy, /NextResponse\.redirect\(signIn\)/);
    assert.match(proxy, /redirect_url", "\/admin"/);
    assert.match(proxy, /!isOwner\(userId, process\.env\.ADMIN_USER_ID\)\) return NextResponse\.rewrite/);
    assert.match(proxy, /"\/__clerk\/\(\.\*\)"/, "the Clerk proxy path is still let through");
  });
});
