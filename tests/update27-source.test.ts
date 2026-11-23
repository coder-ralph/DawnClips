import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// ---- Settings redesign -------------------------------------------------------------------------------------------------

test("Settings is not in the main rails; it and Sign out stay in the More menu", () => {
  for (const file of ["components/layout/sidebar-nav.tsx", "components/layout/mobile-nav.tsx"]) {
    const source = strip(read(file));
    assert.doesNotMatch(source, /label:\s*"Settings"/, `${file} has no Settings item`);
    assert.doesNotMatch(source, /Settings\b[^"]*icon|icon:\s*Settings\b/, `${file} has no Settings icon item`);
  }
  const menu = strip(read("components/layout/account-menu.tsx"));
  assert.match(menu, /label: "Settings"[^}]*href: "\/settings"/);
  assert.match(menu, /label: "Sign out"/);
});

test("the Settings page has the eight sections, in order, and no link out to Clerk's account screen", () => {
  const nav = strip(read("components/settings/settings-nav.tsx"));
  const ids = [...nav.matchAll(/\{ id: "(\w+)", label: "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["profile", "security", "people", "appearance", "privacy", "playback", "notifications", "delete"]);
  // Each id exists as a section on the page.
  const sources = [
    "app/(main)/settings/page.tsx",
    "components/settings/public-profile-section.tsx",
    "components/settings/relationship-links.tsx",
    "components/settings/preferences-form.tsx",
    "components/settings/delete-account.tsx",
  ].map(read).join("\n");
  for (const id of ids) assert.match(sources, new RegExp(`id="${id}"`), `section ${id}`);

  for (const file of [
    "app/(main)/settings/page.tsx",
    "components/settings/account-security.tsx",
    "components/settings/settings-nav.tsx",
    "components/settings/public-profile-section.tsx",
    "components/settings/preferences-form.tsx",
  ]) {
    assert.doesNotMatch(strip(read(file)), /openUserProfile|<UserProfile|UserButton|accounts\.dev|clerk\.com/, file);
  }
});

test("native sign-in & security uses Clerk's own calls, with reverification on the sensitive ones", () => {
  const source = strip(read("components/settings/account-security.tsx"));
  for (const call of ["getSessions()", "createEmailAddress", "prepareVerification", "attemptVerification", "primaryEmailAddressId", "createExternalAccount", ".revoke()", "destroy()", "signOut("]) {
    assert.ok(source.includes(call), call);
  }
  assert.match(source, /useReverification\(\(account: ExternalAccount\) => account\.destroy\(\)\)/);
  assert.match(source, /useReverification\(\(address: string\) => user!\.createEmailAddress/);
  assert.match(source, /useReverification\(\(id: string\) => user!\.update\(\{ primaryEmailAddressId/);
  // The old address is removed only after the new one is verified and primary.
  assert.ok(source.indexOf("attemptVerification") < source.indexOf("makePrimary(resource.id)"));
  assert.ok(source.indexOf("makePrimary(resource.id)") < source.indexOf("removeEmail(previous)"));
  // Disconnect is guarded so a person cannot lock themselves out.
  assert.match(source, /canDisconnectAccount\(/);
});

test("preferences save on their own, with no Save button, through the existing action", () => {
  const form = strip(read("components/settings/preferences-form.tsx"));
  assert.match(form, /updatePreferences/);
  assert.match(form, /setSaveStatus\("saving"\)/);
  assert.match(form, /setSaveStatus\("saved"\)/);
  assert.match(form, /setSaveStatus\("error"\)/);
  assert.doesNotMatch(form, /type="submit"|t\("save"\)/);
  assert.match(form, /onChange=\{onFormChange\}/);
  assert.match(form, /applyTheme\(value\)/);
  // Switching the master off dims the others without disabling them, so their values still submit.
  assert.match(form, /inert=\{notificationsOff\}/);
  // Every field the action reads is a field of the form.
  const action = strip(read("app/(main)/settings/preferences-action.ts"));
  for (const [, name] of action.matchAll(/formData\.get\("(\w+)"\)/g)) {
    assert.ok(form.includes(`name="${name}"`) || form.includes(`flag("${name}")`), `form field ${name}`);
  }
});

test("the three relationship pages still exist and the delete flow keeps its typed confirmation", () => {
  const links = strip(read("components/settings/relationship-links.tsx"));
  assert.match(links, /href=\{`\/settings\/\$\{kind\}`\}/);
  const del = strip(read("components/settings/delete-account.tsx"));
  assert.match(del, /disabled=\{confirmation !== "DELETE"\}/);
  assert.match(del, /\/api\/user\/delete/);
});

// ---- Notifications, badge, push ------------------------------------------------------------------------------------

test("the notification list knows 'liked your comment' and keeps the badge store in step", () => {
  const list = strip(read("components/notifications/notification-list.tsx"));
  assert.match(list, /comment_like: "liked your comment"/);
  assert.match(list, /decrementUnread\(\)/);
  assert.match(list, /clearUnread\(\)/);
  for (const file of ["components/layout/sidebar-nav.tsx", "components/layout/mobile-nav.tsx"]) {
    assert.match(strip(read(file)), /useUnreadCount\(unread\)/, file);
  }
});

test("push is sent after the response, only for actions that notify, and never before the person opts in", () => {
  const social = strip(read("lib/social.ts"));
  assert.match(social, /if \(notifyingActions\.has\(name\)\) after\(deliverPendingPush\)/);
  for (const action of ["set_like", "set_follow", "add_comment", "add_comment_with_media", "set_comment_like"]) assert.ok(social.includes(`"${action}"`), action);
  // The permission prompt is only reachable from the switch, never on load.
  const client = strip(read("lib/push-client.ts"));
  assert.equal([...client.matchAll(/requestPermission\(/g)].length, 1);
  const enable = client.slice(client.indexOf("export async function enablePush"), client.indexOf("export async function disablePush"));
  assert.match(enable, /requestPermission\(/);
  for (const file of ["app/layout.tsx", "components/layout/app-shell.tsx"]) assert.doesNotMatch(strip(read(file)), /enablePush|requestPermission/, file);
});

test("service worker handles push and clicks only, and the manifest makes the app installable", () => {
  const sw = strip(read("public/sw.js"));
  assert.match(sw, /addEventListener\("push"/);
  assert.match(sw, /addEventListener\("notificationclick"/);
  assert.doesNotMatch(sw, /addEventListener\("fetch"|caches\./, "it caches nothing and never touches requests");
  // Read raw: the "//" inside the check would be taken for a comment by strip().
  assert.match(read("public/sw.js"), /startsWith\("\/"\) && !data\.url\.startsWith\("\/\/"\)/, "only same-origin paths are opened");
  const manifest = strip(read("app/manifest.ts"));
  assert.match(manifest, /display: "standalone"/);
  assert.match(manifest, /start_url: "\/"/);
});

test("web_push_enabled is no longer forced off by the preferences action", () => {
  assert.doesNotMatch(strip(read("app/(main)/settings/preferences-action.ts")), /web_push_enabled/);
});

test("the README no longer says web push is not implemented", () => {
  const readme = read("README.md");
  assert.doesNotMatch(readme, /Web push is not implemented/i);
  assert.doesNotMatch(readme, /web push setting stays off/i);
  assert.match(readme, /VAPID_PRIVATE_KEY/);
  assert.match(readme, /schema-phase18\.sql/);
});

// ---- Dropdowns and the modal skeleton -----------------------------------------------------------------------------------

test("Report reason and Who can comment use the shared SelectMenu, not a native <select>", () => {
  for (const file of ["components/feed/report-clip.tsx", "components/video/clip-owner-controls.tsx"]) {
    const source = strip(read(file));
    assert.match(source, /<SelectMenu/, file);
    assert.doesNotMatch(source, /<select\b/, file);
  }
});

// ---- web-push ---------------------------------------------------------------------------------------------------------

test("web-push v4 is ESM with named exports only, so it is imported as a namespace", () => {
  const push = strip(read("lib/push.ts"));
  assert.match(push, /import \* as webpush from "web-push"/);
  assert.doesNotMatch(push, /import webpush from/);
});

test("web-push builds a request with the Topic and TTL the sender asks for (no network)", async () => {
  const webpush = await import("web-push");
  const keys = webpush.generateVAPIDKeys();
  webpush.setVapidDetails("mailto:push@example.com", keys.publicKey, keys.privateKey);
  // A syntactically valid browser subscription: P-256 public key and 16-byte auth secret.
  const { createECDH, randomBytes } = await import("node:crypto");
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const b64 = (buffer: Buffer) => buffer.toString("base64url");
  const subscription = { endpoint: "https://push.example.com/send/abc", keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(randomBytes(16)) } };
  const id = "0f8fad5bd9cb469fa16570867728950e";
  const details = webpush.generateRequestDetails(subscription, JSON.stringify({ body: "x" }), { TTL: 3600, urgency: "normal", topic: id });
  assert.equal(Number(details.headers.TTL), 3600);
  assert.equal(details.headers.Topic, id);
  assert.equal(details.headers.Urgency, "normal");
  assert.match(String(details.headers.Authorization), /^vapid /);
  assert.equal(details.endpoint, subscription.endpoint);
});
