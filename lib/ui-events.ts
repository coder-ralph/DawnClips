/** Tiny browser events so server-rendered chrome can open client-owned UI. */
/** The New clip button and the /upload page: opens the "Post a Clip / Post Photos" chooser. */
export const OPEN_UPLOAD_EVENT = "dawnclips:open-upload";
/** Opened by the chooser: the video composer (unchanged) and the photo composer. */
export const OPEN_CLIP_COMPOSER_EVENT = "dawnclips:open-clip-composer";
export const OPEN_PHOTO_COMPOSER_EVENT = "dawnclips:open-photo-composer";
export const CLIP_PUBLISHED_EVENT = "dawnclips:clip-published";
export const CLIP_CHANGED_EVENT = "dawnclips:clip-changed";

export function openUploadModal() {
  window.dispatchEvent(new Event(OPEN_UPLOAD_EVENT));
}

/** A card's Comment button: opens the comments modal (components/social/comments-modal.tsx) for that clip or photo post. */
export const OPEN_COMMENTS_EVENT = "dawnclips:open-comments";
export type CommentsTarget = {
  clipId: string;
  /** Whose clip or post it is, for the modal's title. */
  authorName: string;
  kind?: string;
  /** The comment count the card is showing. */
  count: number;
};

/**
 * Asks the comments modal to open. Returns false when nothing took the request (the modal is mounted by a part of the page
 * that loads after the feed, so a very early click can come first); the caller then falls back to the viewer's comments.
 */
export function openComments(target: CommentsTarget): boolean {
  return !window.dispatchEvent(new CustomEvent<CommentsTarget>(OPEN_COMMENTS_EVENT, { detail: target, cancelable: true }));
}
/** Fired when notifications changed somewhere else (another device or tab), so an open notification list loads them again. */
export const NOTIFICATIONS_CHANGED_EVENT = "dawnclips:notifications-changed";
