import assert from "node:assert/strict";
import test from "node:test";
import { appendUnique } from "../lib/feed-merge";
import { pushName, pushPayload } from "../lib/push-message";
import { classifyPushSupport, urlBase64ToBytes } from "../lib/push-client";
import { clearUnread, decrementUnread, getUnread, resetUnread, setUnread, syncUnread } from "../lib/unread-store";
import {
  canDisconnectAccount,
  clerkErrorMessage,
  deviceLabel,
  isCancelledByPerson,
  isCompleteCode,
  isValidEmail,
  lastActiveLabel,
  locationLabel,
  normalizeCode,
  normalizeEmail,
  providerName,
  sessionCountLabel,
  sortSessions,
} from "../lib/account-security";

// ---- feed merge ---------------------------------------------------------------------------------------------------

test("appendUnique keeps order, skips repeated ids and returns the same array when nothing is new", () => {
  const current = [{ id: "a" }, { id: "b" }];
  assert.deepEqual(appendUnique(current, [{ id: "b" }, { id: "c" }, { id: "c" }, { id: "d" }]).map((c) => c.id), ["a", "b", "c", "d"]);
  assert.equal(appendUnique(current, [{ id: "a" }]), current);
  assert.equal(appendUnique(current, []), current);
  assert.deepEqual(appendUnique([], [{ id: "x" }, { id: "x" }]).map((c) => c.id), ["x"]);
});

// ---- unread badge store ---------------------------------------------------------------------------------------------

test("unread store: reading one, reading all, never below zero, and a new server count starts again", () => {
  resetUnread();
  syncUnread(5);
  assert.equal(getUnread(), 5);
  decrementUnread();
  assert.equal(getUnread(), 4);
  syncUnread(5); // same server count again (a re-render): local changes win
  assert.equal(getUnread(), 4);
  clearUnread();
  assert.equal(getUnread(), 0);
  decrementUnread(3);
  assert.equal(getUnread(), 0, "never negative");
  setUnread(2);
  assert.equal(getUnread(), 2);
  syncUnread(7); // fresh server data
  assert.equal(getUnread(), 7);
  setUnread(-4);
  assert.equal(getUnread(), 0);
  resetUnread();
});

// ---- browser notification text and routes ----------------------------------------------------------------------------

test("push text and destinations match the six notification kinds", () => {
  const base = { id: "abc", actor_name: "Mika", actor_username: "mika", clip_id: "c1", clip_kind: "video" as const };
  assert.equal(pushPayload({ ...base, type: "follow" })?.body, "Mika started following you! Follow them back now!");
  assert.equal(pushPayload({ ...base, type: "follow" })?.url, "/profile/mika");
  assert.equal(pushPayload({ ...base, type: "like" })?.body, "Mika liked your clip");
  assert.equal(pushPayload({ ...base, type: "like" })?.url, "/clip/c1");
  assert.equal(pushPayload({ ...base, type: "comment" })?.body, "Mika commented on your clip");
  assert.equal(pushPayload({ ...base, type: "comment" })?.url, "/clip/c1#comments");
  assert.equal(pushPayload({ ...base, type: "reply" })?.body, "Mika replied to your comment");
  assert.equal(pushPayload({ ...base, type: "comment_like" })?.body, "Mika liked your comment");
  assert.equal(pushPayload({ ...base, type: "comment_like" })?.url, "/clip/c1#comments");
  const photo = { ...base, clip_kind: "photo" as const };
  assert.equal(pushPayload({ ...photo, type: "comment" })?.body, "Mika commented on your post");
  assert.equal(pushPayload({ ...photo, type: "comment" })?.url, "/post/c1#comments");
  assert.equal(pushPayload({ ...photo, type: "like" })?.body, "Mika liked your post");
  assert.equal(pushPayload({ ...base, type: "like" })?.tag, "dawnclips-abc");
  assert.equal(pushPayload({ id: "x", type: "bogus" as never }), null);
});

test("push text never trusts the display name", () => {
  assert.equal(pushName(null), "Someone");
  assert.equal(pushName("  \u0007\n "), "Someone");
  assert.equal(pushName("A\nB\u0000C"), "A B C");
  assert.ok(pushName("x".repeat(200)).length <= 40);
  assert.equal(pushPayload({ id: "1", type: "like", clip_id: null })?.url, "/notifications");
  assert.equal(pushPayload({ id: "1", type: "follow", actor_username: "a b/c" })?.url, "/profile/a%20b%2Fc");
});

test("push support: ready, iOS needs the home screen, everything else is unsupported", () => {
  const all = { hasServiceWorker: true, hasPushManager: true, hasNotification: true, isIOS: false, isStandalone: false };
  assert.equal(classifyPushSupport(all), "supported");
  assert.equal(classifyPushSupport({ ...all, hasPushManager: false, isIOS: true }), "needs-install");
  assert.equal(classifyPushSupport({ ...all, hasPushManager: false, isIOS: true, isStandalone: true }), "unsupported");
  assert.equal(classifyPushSupport({ ...all, hasServiceWorker: false }), "unsupported");
  assert.equal(classifyPushSupport({ ...all, hasNotification: false }), "unsupported");
});

test("the VAPID key is decoded from URL-safe base64", () => {
  assert.deepEqual([...urlBase64ToBytes("-_8")], [251, 255]);
  assert.deepEqual([...urlBase64ToBytes("AQID")], [1, 2, 3]);
});

// ---- sign-in & security helpers ---------------------------------------------------------------------------------------

test("session descriptions", () => {
  assert.equal(deviceLabel({ browserName: "Chrome", deviceType: "Windows" }), "Chrome on Windows");
  assert.equal(deviceLabel({ browserName: "Safari", isMobile: true }), "Safari on mobile");
  assert.equal(deviceLabel(null), "Unknown device");
  assert.equal(locationLabel({ city: "Cebu City", country: "Philippines" }), "Cebu City, Philippines");
  assert.equal(locationLabel({ country: "Philippines" }), "Philippines");
  assert.equal(locationLabel(undefined), "Location unknown");
  assert.equal(sessionCountLabel(1), "1 active session");
  assert.equal(sessionCountLabel(3), "3 active sessions");
});

test("last active reads as a short age, and the current session is 'Active now'", () => {
  const now = 1_000_000_000_000;
  assert.equal(lastActiveLabel(now - 5_000, true, now), "Active now");
  assert.equal(lastActiveLabel(now - 5_000, false, now), "Last active just now");
  assert.equal(lastActiveLabel(now - 10 * 60_000, false, now), "Last active 10m ago");
  assert.equal(lastActiveLabel(new Date(now - 3 * 3_600_000), false, now), "Last active 3h ago");
  assert.equal(lastActiveLabel(now - 50 * 3_600_000, false, now), "Last active 2d ago");
  assert.equal(lastActiveLabel(null, false, now), "");
  assert.equal(lastActiveLabel(now + 60_000, false, now), "Last active just now", "clock skew never shows a negative age");
});

test("sessions list the current device first, then most recent", () => {
  const sessions = [
    { id: "old", lastActiveAt: 1 },
    { id: "me", lastActiveAt: 2 },
    { id: "new", lastActiveAt: 9 },
  ];
  assert.deepEqual(sortSessions(sessions, "me").map((s) => s.id), ["me", "new", "old"]);
  assert.deepEqual(sortSessions(sessions, null).map((s) => s.id), ["new", "me", "old"]);
});

test("email and code input rules", () => {
  assert.equal(normalizeEmail("  Mika@Example.COM "), "mika@example.com");
  assert.equal(isValidEmail("mika@example.com"), true);
  for (const bad of ["", "mika", "mika@", "@example.com", "mika@example", "a b@example.com", `${"a".repeat(250)}@x.com`]) assert.equal(isValidEmail(bad), false, bad);
  assert.equal(normalizeCode("12 34-56 78"), "123456");
  assert.equal(isCompleteCode("123456"), true);
  assert.equal(isCompleteCode("12345"), false);
  assert.equal(isCompleteCode("12345a"), false);
});

test("Clerk errors become one sentence, never a raw payload", () => {
  assert.equal(clerkErrorMessage({ errors: [{ code: "form_identifier_exists" }] }, "x"), "That email address is already used by another account.");
  assert.equal(clerkErrorMessage({ errors: [{ code: "form_code_incorrect" }] }, "x"), "That code is not right. Check it and try again.");
  assert.equal(clerkErrorMessage({ errors: [{ code: "unmapped", longMessage: "You must keep one way to sign in." }] }, "fallback"), "You must keep one way to sign in.");
  assert.equal(clerkErrorMessage({ errors: [{ code: "unmapped", longMessage: '{"a":1}' }] }, "fallback"), "fallback");
  assert.equal(clerkErrorMessage(new Error("boom"), "fallback"), "fallback");
  assert.equal(clerkErrorMessage(null, "fallback"), "fallback");
  assert.equal(isCancelledByPerson({ code: "reverification_cancelled" }), true);
  assert.equal(isCancelledByPerson({ code: "form_code_incorrect" }), false);
  assert.equal(isCancelledByPerson(undefined), false);
});

test("a connected account is only disconnected while another way to sign in remains", () => {
  assert.equal(canDisconnectAccount({ connectedCount: 1, hasVerifiedEmail: true }), true);
  assert.equal(canDisconnectAccount({ connectedCount: 1, hasVerifiedEmail: false }), false);
  assert.equal(canDisconnectAccount({ connectedCount: 2, hasVerifiedEmail: false }), true);
  assert.equal(providerName("oauth_google"), "Google");
  assert.equal(providerName("google"), "Google");
  assert.equal(providerName("tiktok"), "Tiktok");
});
