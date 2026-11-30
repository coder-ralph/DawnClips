import { z } from "zod";
import { POST_DESCRIPTION_MAX, POST_TITLE_MAX, clipTextLength } from "@/lib/clip-text";
import { isValidTag, tagKey } from "@/lib/heroes";
import { maxClipBytes } from "@/lib/video";

export const clipVisibility = z.enum(["public", "unlisted", "private"]);
export const feedName = z.enum(["foryou", "following", "trending", "latest"]);

export const heroTags = z
  .array(z.string())
  .max(5, "Add up to 5 tags.")
  .refine((tags) => new Set(tags.map(tagKey)).size === tags.length, "Tags must be unique (capital letters do not make a tag different).")
  .refine((tags) => tags.every((tag) => isValidTag(tag)), "Tags can use letters, numbers, spaces and hyphens (up to 40 characters).");

/** A post's title and description each have their own limit (spaces, punctuation and line breaks count; an emoji is one). */
export const titleLimitMessage = `Keep the title under ${POST_TITLE_MAX} characters.`;
export const descriptionLimitMessage = `Keep the description under ${POST_DESCRIPTION_MAX} characters.`;
// The .max on the fields only bounds the payload (an emoji is two UTF-16 units); the exact count is clipTextLength.
const title = z.string().trim().refine((text) => clipTextLength(text) <= POST_TITLE_MAX, titleLimitMessage);
const description = z.string().trim().refine((text) => clipTextLength(text) <= POST_DESCRIPTION_MAX, descriptionLimitMessage);
export const postTitleField = title.max(POST_TITLE_MAX * 4, titleLimitMessage);
export const postDescriptionField = description.max(POST_DESCRIPTION_MAX * 4, descriptionLimitMessage).default("");

export const uploadInitiateSchema = z.object({
  title: postTitleField.min(1, "Title is required."),
  description: postDescriptionField,
  heroTags,
  visibility: clipVisibility.default("public"),
  fileSize: z.number().int().positive().max(maxClipBytes(), "Video must be 100 MB or smaller."),
  mimeType: z.literal("video/mp4", { message: "Only MP4 videos are accepted." }),
  fileName: z.string().trim().max(200),
  posterSize: z.number().int().positive().max(2_000_000).optional(),
});

export const uploadCompleteSchema = z.object({
  clipId: z.string().uuid(),
  posterUploaded: z.boolean().default(false),
});

export const uploadCancelSchema = z.object({
  clipId: z.string().uuid(),
});

export const reportSchema = z.object({
  targetId: z.string().uuid(),
  targetType: z.enum(["clip", "comment", "profile"]),
  reason: z.enum(["spam", "harassment", "hate", "violence", "sexual", "copyright", "other"]),
  description: z.string().trim().max(1000).default(""),
});

export const feedQuerySchema = z.object({
  feed: feedName.default("foryou"),
  cursor: z.string().max(500).optional(),
});

/**
 * A text edit of a video or a photo post. A video needs a title; a photo post's title is optional, so the empty title is
 * allowed here and the database function (which knows the kind) requires it for videos. The 90 and 500 limits are held
 * by the database against the saved post, because a post saved under the earlier limits (a title up to 120, a longer
 * description) may keep its longer field exactly as it is; here only the most the table could ever hold is bounded.
 */
export const clipEditSchema = z.object({
  title: z.string().trim().max(120, "The title can be up to 120 characters."),
  description: z.string().trim().max(2000, descriptionLimitMessage).default(""),
  heroTags,
});

export const momentsSchema = z.object({
  moments: z
    .array(
      z.object({
        at: z.number().int().min(0).max(86_400),
        label: z.string().trim().min(1).max(24),
      }),
    )
    .max(8, "Add up to 8 moments."),
});

export const watchSchema = z.object({
  seconds: z.number().int().min(1).max(21_600),
});
