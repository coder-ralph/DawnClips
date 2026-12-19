import "server-only";
import { randomBytes } from "node:crypto";
import { requiresStableSecret, resolveVisitorSecret, visitorKeysFor, type VisitorKeys } from "@/lib/visitor-keys";

let developmentSecret: string | undefined;
let warned = false;

/**
 * The keys that identify a signed-out visitor for view and watch counting, or null when this visit must not be counted:
 * no usable address, or (in production) no stable VISITOR_HASH_SECRET. Counting nothing is the safe failure; a random secret
 * per serverless instance would let one visitor be counted once per instance.
 */
export function visitorKeys(request: Request): VisitorKeys | null {
  const secret = resolveVisitorSecret(process.env, () => (developmentSecret ??= randomBytes(32).toString("hex")));
  if (!secret) {
    if (!warned) {
      warned = true;
      console.error("[visitor] VISITOR_HASH_SECRET is missing or shorter than 32 characters; signed-out views and watch time are not counted.");
    }
    return null;
  }
  return visitorKeysFor(secret, request.headers, { fallbackIp: requiresStableSecret(process.env) ? undefined : "127.0.0.1" });
}
