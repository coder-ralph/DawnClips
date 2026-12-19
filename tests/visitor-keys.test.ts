import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MIN_VISITOR_SECRET_LENGTH,
  clientIp,
  normalizeIp,
  requiresStableSecret,
  resolveVisitorSecret,
  visitorKeysFor,
} from "../lib/visitor-keys";

/** Phase 28: the keys that identify a signed-out visitor. Pure functions, so every rule here runs without a server. */

const SECRET = "s".repeat(MIN_VISITOR_SECRET_LENGTH);
const headers = (values: Record<string, string>) => new Headers(values);
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("production needs a stable secret: missing or short means signed-out visits are not counted, never a random fallback", () => {
  const random = () => "random-per-instance-secret-that-must-not-be-used-in-production";
  const production = { NODE_ENV: "production", VERCEL_ENV: "production" };
  assert.equal(resolveVisitorSecret(production, random), null, "missing");
  assert.equal(resolveVisitorSecret({ ...production, VISITOR_HASH_SECRET: "" }, random), null, "empty");
  assert.equal(resolveVisitorSecret({ ...production, VISITOR_HASH_SECRET: "   " }, random), null, "blank");
  assert.equal(resolveVisitorSecret({ ...production, VISITOR_HASH_SECRET: "x".repeat(MIN_VISITOR_SECRET_LENGTH - 1) }, random), null, "short");
  assert.equal(resolveVisitorSecret({ NODE_ENV: "production" }, random), null, "production build with no VERCEL_ENV (self-hosted)");
  assert.equal(resolveVisitorSecret({ ...production, VISITOR_HASH_SECRET: SECRET }, random), SECRET);
  assert.equal(resolveVisitorSecret({ ...production, VISITOR_HASH_SECRET: `  ${SECRET}  ` }, random), SECRET, "surrounding spaces are trimmed");
});

test("only local development and Vercel previews may use the random fallback", () => {
  const random = () => "dev-secret";
  assert.equal(resolveVisitorSecret({ NODE_ENV: "development" }, random), "dev-secret");
  assert.equal(resolveVisitorSecret({}, random), "dev-secret");
  assert.equal(resolveVisitorSecret({ NODE_ENV: "production", VERCEL_ENV: "preview" }, random), "dev-secret");
  assert.equal(resolveVisitorSecret({ NODE_ENV: "development", VISITOR_HASH_SECRET: "short" }, random), "dev-secret");
  assert.equal(resolveVisitorSecret({ NODE_ENV: "development", VISITOR_HASH_SECRET: SECRET }, random), SECRET);
  assert.equal(requiresStableSecret({ NODE_ENV: "production", VERCEL_ENV: "production" }), true);
  assert.equal(requiresStableSecret({ NODE_ENV: "production", VERCEL_ENV: "preview" }), false);
  assert.equal(requiresStableSecret({ NODE_ENV: "development" }), false);
});

test("the keys are stable, keyed, 64 hex characters, and never contain the address or the user agent", () => {
  const request = headers({ "x-vercel-forwarded-for": "203.0.113.7", "user-agent": "Mozilla/5.0 Test" });
  const a = visitorKeysFor(SECRET, request);
  const b = visitorKeysFor(SECRET, request);
  assert.ok(a && b);
  assert.deepEqual(a, b, "the same request gives the same keys on every instance that has the same secret");
  assert.match(a.visitor, /^[0-9a-f]{64}$/);
  assert.match(a.ipKey, /^[0-9a-f]{64}$/);
  assert.notEqual(a.visitor, a.ipKey);
  assert.ok(!JSON.stringify(a).includes("203.0.113.7") && !JSON.stringify(a).includes("Mozilla"));
  const other = visitorKeysFor("t".repeat(MIN_VISITOR_SECRET_LENGTH), request);
  assert.notDeepEqual(other, a, "a different secret gives different keys");
});

test("the keys do not depend on the date, so a visitor keeps the same identity across UTC midnight and the cooldown cannot be restarted", () => {
  const request = headers({ "x-vercel-forwarded-for": "198.51.100.9", "user-agent": "UA" });
  const RealDate = Date;
  const at = (iso: string) => {
    const fixed = new RealDate(iso).getTime();
    globalThis.Date = class extends RealDate {
      constructor(value?: number | string | Date) {
        super(value ?? fixed);
      }
      static override now() {
        return fixed;
      }
    } as DateConstructor;
  };
  try {
    at("2026-12-17T23:59:30Z");
    const before = visitorKeysFor(SECRET, request);
    at("2026-12-18T00:00:30Z");
    const after = visitorKeysFor(SECRET, request);
    at("2027-03-01T12:00:00Z");
    const later = visitorKeysFor(SECRET, request);
    assert.deepEqual(after, before);
    assert.deepEqual(later, before);
  } finally {
    globalThis.Date = RealDate;
  }
  const source = read("lib/visitor-keys.ts").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(source, /\bDate\b|getUTC|toISOString|Intl\./, "no date or time input in the key code");
});

test("a different user agent is a different visitor from the same address; the address key is shared", () => {
  const one = visitorKeysFor(SECRET, headers({ "x-vercel-forwarded-for": "203.0.113.7", "user-agent": "A" }));
  const two = visitorKeysFor(SECRET, headers({ "x-vercel-forwarded-for": "203.0.113.7", "user-agent": "B" }));
  const elsewhere = visitorKeysFor(SECRET, headers({ "x-vercel-forwarded-for": "203.0.113.8", "user-agent": "A" }));
  assert.ok(one && two && elsewhere);
  assert.notEqual(one.visitor, two.visitor);
  assert.equal(one.ipKey, two.ipKey, "rotating the user agent does not give a new per-address allowance");
  assert.notEqual(one.visitor, elsewhere.visitor);
  assert.notEqual(one.ipKey, elsewhere.ipKey);
  const long = visitorKeysFor(SECRET, headers({ "x-vercel-forwarded-for": "203.0.113.7", "user-agent": "A".repeat(10_000) }));
  const longer = visitorKeysFor(SECRET, headers({ "x-vercel-forwarded-for": "203.0.113.7", "user-agent": "A".repeat(20_000) }));
  assert.deepEqual(long, longer, "the user agent is cut at 256 characters, so a huge header cannot be used to mint visitors");
  assert.equal(visitorKeysFor(SECRET, headers({ "x-vercel-forwarded-for": "203.0.113.7" }))?.visitor.length, 64, "no user agent is allowed");
});

test("the address comes from Vercel's headers, first entry, and junk is refused", () => {
  assert.equal(clientIp(headers({ "x-vercel-forwarded-for": "203.0.113.7", "x-forwarded-for": "1.1.1.1" })), "203.0.113.7", "x-vercel-forwarded-for wins");
  assert.equal(clientIp(headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1" })), "203.0.113.7");
  assert.equal(clientIp(headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })), "203.0.113.7", "first entry");
  assert.equal(clientIp(headers({})), null);
  assert.equal(clientIp(headers({ "x-forwarded-for": "not-an-ip" })), null);
  assert.equal(clientIp(headers({ "x-forwarded-for": "999.1.1.1" })), null);
  assert.equal(clientIp(headers({ "x-forwarded-for": "<script>" })), null);
  assert.equal(visitorKeysFor(SECRET, headers({})), null, "no address: not counted");
  assert.ok(visitorKeysFor(SECRET, headers({}), { fallbackIp: "127.0.0.1" }), "development may supply a loopback address");
});

test("an IPv6 address counts as its /64, and an IPv4-mapped address as its IPv4", () => {
  assert.equal(normalizeIp("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), "2001:db8:1:2::/64");
  assert.equal(normalizeIp("2001:DB8:1:2::1"), "2001:db8:1:2::/64");
  assert.equal(normalizeIp("2001:db8:1:2:ffff:ffff:ffff:ffff"), normalizeIp("2001:db8:1:2::"), "the low 64 bits do not matter");
  assert.notEqual(normalizeIp("2001:db8:1:3::1"), normalizeIp("2001:db8:1:2::1"));
  assert.equal(normalizeIp("::1"), "0:0:0:0::/64");
  assert.equal(normalizeIp("::ffff:203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeIp("::ffff:cb00:7107"), "203.0.113.7");
  assert.equal(normalizeIp("fe80::1%eth0"), "fe80:0:0:0::/64", "a zone id is dropped");
  assert.equal(normalizeIp("203.0.113.7"), "203.0.113.7");
  assert.equal(normalizeIp("  203.0.113.7 "), "203.0.113.7");
  assert.equal(normalizeIp("1:2:3"), null);
  assert.equal(normalizeIp(""), null);
  const a = visitorKeysFor(SECRET, headers({ "x-forwarded-for": "2001:db8:1:2::1", "user-agent": "A" }));
  const b = visitorKeysFor(SECRET, headers({ "x-forwarded-for": "2001:db8:1:2:dead:beef:0:9", "user-agent": "A" }));
  assert.deepEqual(a, b, "rotating the low bits of an IPv6 address is the same visitor");
});

test("the routes use the keys and never read an address or user agent themselves", () => {
  for (const path of ["app/api/clips/[id]/view/route.ts", "app/api/clips/[id]/watch/route.ts"]) {
    const source = read(path);
    assert.match(source, /import \{ visitorKeys \} from "@\/lib\/visitor"/, path);
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(code, /x-forwarded-for|x-real-ip|user-agent|headers\.get|VISITOR_HASH_SECRET/i, `${path} leaves addresses and the secret to lib/visitor`);
  }
  const visitor = read("lib/visitor.ts");
  assert.match(visitor, /^import "server-only";/m);
  assert.match(visitor, /resolveVisitorSecret\(process\.env/);
  assert.doesNotMatch(read("lib/visitor-keys.ts"), /process\.env|server-only/, "the pure module reads no environment");
});
