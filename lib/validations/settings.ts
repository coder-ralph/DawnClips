import { z } from "zod";
import { MENTION_POLICIES } from "@/lib/mention-policy";

const flag = z.enum(["on", "off"]).optional();

export const preferencesSchema = z.object({
  theme: z.enum(["light", "dark", "system"]),
  language: z.enum(["en", "tl", "id"]),
  showHighlights: flag,
  showPosts: flag,
  showFollowing: flag,
  showFollowers: flag,
  showComments: flag,
  showLikes: flag,
  autoplay: flag,
  defaultMuted: flag,
  inAppNotifications: flag,
  notifyLikes: flag,
  notifyComments: flag,
  notifyReplies: flag,
  notifyFollows: flag,
  /** Left out by a form that predates the setting: then the stored choice is not touched. */
  mentionPolicy: z.enum(MENTION_POLICIES).optional(),
});

export function flagValue(value: string | undefined) {
  return value === "on";
}
