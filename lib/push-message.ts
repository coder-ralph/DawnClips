import { clipPath } from "@/lib/routes";

/**
 * What a browser notification says and where tapping it goes. Pure, so it is tested without a server. The sender
 * (lib/push.ts) gives it one claimed notification; the service worker (public/sw.js) shows `title` and `body` and opens
 * `url`.
 */
export type PushNotice = {
  id: string;
  type: "like" | "comment" | "reply" | "follow" | "comment_like" | "mention_post" | "mention_comment";
  actor_name?: string | null;
  actor_username?: string | null;
  clip_id?: string | null;
  clip_kind?: "video" | "photo" | null;
};

export type PushPayload = {
  title: string;
  body: string;
  /** Same-origin path the notification opens. */
  url: string;
  /** One per notification, so showing the same one twice replaces it instead of stacking. */
  tag: string;
  icon: string;
  badge: string;
};

/** A display name goes into a sentence on someone's lock screen: no control characters, no wall of text. */
export function pushName(value: string | null | undefined) {
  const clean = (value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return "Someone";
  return clean.length > 40 ? `${clean.slice(0, 39)}…` : clean;
}

export function pushPayload(notice: PushNotice): PushPayload | null {
  const name = pushName(notice.actor_name);
  const subject = notice.clip_kind === "photo" ? "post" : "clip";
  const clip = notice.clip_id ? { id: notice.clip_id, kind: notice.clip_kind } : null;
  let body: string;
  let url: string;
  switch (notice.type) {
    case "follow":
      body = `${name} started following you! Follow them back now!`;
      url = notice.actor_username ? `/profile/${encodeURIComponent(notice.actor_username)}` : "/notifications";
      break;
    case "like":
      body = `${name} liked your ${subject}`;
      url = clip ? clipPath(clip) : "/notifications";
      break;
    case "comment":
      body = `${name} commented on your ${subject}`;
      url = clip ? clipPath(clip, "#comments") : "/notifications";
      break;
    case "reply":
      body = `${name} replied to your comment`;
      url = clip ? clipPath(clip, "#comments") : "/notifications";
      break;
    case "comment_like":
      body = `${name} liked your comment`;
      url = clip ? clipPath(clip, "#comments") : "/notifications";
      break;
    case "mention_post":
      body = `${name} mentioned you in a post`;
      url = clip ? clipPath(clip) : "/notifications";
      break;
    case "mention_comment":
      body = `${name} mentioned you in a comment`;
      url = clip ? clipPath(clip, "#comments") : "/notifications";
      break;
    default:
      return null;
  }
  return { title: "DawnClips", body, url, tag: `dawnclips-${notice.id}`, icon: "/logo-mark.png", badge: "/push-badge.png" };
}
