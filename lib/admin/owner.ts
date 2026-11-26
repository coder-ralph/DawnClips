import { timingSafeEqual } from "node:crypto";

/**
 * Who may open the admin area. Pure, so the rule can be tested without a server: the single authorized identity is
 * the Clerk user ID in the server-only `ADMIN_USER_ID` variable.
 *
 * It fails closed. A missing, empty or malformed value authorizes nobody (a typo must never turn into "anyone", and a
 * wildcard or a list is not understood), and so does a missing user ID.
 */
const clerkUserId = /^user_[A-Za-z0-9]{10,64}$/;

/** The configured owner ID, or null when it is missing or is not shaped like a Clerk user ID. */
export function parseOwnerId(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  return trimmed && clerkUserId.test(trimmed) ? trimmed : null;
}

export function isOwner(userId: string | null | undefined, configured: string | undefined | null): boolean {
  const owner = parseOwnerId(configured);
  if (!owner || !userId) return false;
  const given = Buffer.from(userId);
  const wanted = Buffer.from(owner);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** True for `/admin` and everything below it (and not for look-alikes such as `/administrator`). */
export function isAdminPath(pathname: string): boolean {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}
