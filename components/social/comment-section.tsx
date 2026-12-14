"use client";

import { useAuth } from "@clerk/nextjs";
import { Eye, EyeOff, Flag, Heart, ImageOff, MessageCircle, MoreHorizontal, Pencil, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { ReportDialog } from "@/components/feed/report-clip";
import { FreshBar } from "@/components/social/fresh-bar";
import { ProfileHoverLink } from "@/components/social/profile-hover-card";
import { CommentComposer, type CommentAttachment } from "@/components/social/comment-composer";
import { LinkPreviewCard } from "@/components/social/link-preview-card";
import { ActionMenu } from "@/components/ui/action-menu";
import { Avatar } from "@/components/ui/avatar";
import { Button, buttonClasses } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass } from "@/components/ui/field";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { LinkedText } from "@/components/ui/linked-text";
import { RelativeTime } from "@/components/ui/relative-time";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { usePlayerController } from "@/components/video/player-context";
import { commentLikeLabel } from "@/lib/a11y-labels";
import { browserStorage, readHidden, withHidden, writeHidden } from "@/lib/hidden-comments";
import { apiErrorMessage } from "@/lib/api-client";
import { withLike, withLikeDefaults, withLikeState } from "@/lib/comment-likes";
import { countAfterSave, formatClipTime, normalizeClipSeconds, replyPrefill, startsWithMention, withPostStatus, type PostStatus } from "@/lib/comment-posting";
import { publishClipState, publishServerClipState } from "@/lib/clip-state";
import { mergeServerComments, revealAfterSync } from "@/lib/comment-sync";
import { commentImagePrepare, prepareImage, type PreparedImage } from "@/lib/image-prepare";
import { createMutationTracker, type LiveChange } from "@/lib/live-sync";
import { isRetryableCommentFailure } from "@/lib/media";
import { nextRevealCount, removeSubtree, replyToggleLabel, restoreComments, subtreeIds, threadReplies, threadRootId, visibleComments } from "@/lib/comment-tree";
import { useLiveSync } from "@/lib/use-live-sync";
import { getViewerSeed } from "@/lib/viewer-seed";
import { cn } from "@/lib/utils";
import { formatCount } from "@/lib/video";

type Comment = {
  id: string;
  parent_id: string | null;
  content: string | null;
  created_at: string;
  /** Set only when the text was changed after it was posted. */
  edited_at?: string | null;
  /** Whole seconds into the clip for a timed comment ("@ 0:05"); null or missing for an ordinary comment. */
  clip_seconds?: number | null;
  /** Only on this device, for a comment that has not been saved yet: on its way, or it did not go through. */
  post_status?: PostStatus;
  post_error?: string;
  /** The text names someone who does not allow @mentions from this person: Edit, not Retry. */
  post_refused?: boolean;
  deleted: boolean;
  is_own: boolean;
  likes_count: number;
  liked: boolean;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  /** The image attached to the comment, signed for this viewer (the R2 bucket is private). */
  media?: { id: string; width: number; height: number; url: string } | null;
};

type Attachment = CommentAttachment & { token: number; mediaId?: string; width: number; height: number; error?: string; image: PreparedImage };

/** What is needed to send (or send again) a comment that is on screen but not saved yet. */
type Outgoing = { parentId: string | null; text: string; attached: Attachment | null; seconds: number | null };

export type CommentViewer = { username: string; displayName: string; avatarUrl: string | null };

const MAX_LENGTH = 500;

/** The database changes that make this list worth loading again: comments on this clip being added or edited. */
function commentChanges(clipId: string): LiveChange[] {
  const filter = `clip_id=eq.${clipId}`;
  return [
    { table: "comments", event: "INSERT", filter },
    { table: "comments", event: "UPDATE", filter },
  ];
}

export function CommentSection({
  clipId,
  initialCount,
  viewer,
  layout = "inline",
}: {
  clipId: string;
  initialCount: number;
  viewer: CommentViewer | null;
  /**
   * "inline" (the viewer's side panel): the box sits above a list that is capped in height.
   * "modal" (the comments modal): the list fills the space it is given and the box stays pinned under it.
   */
  layout?: "inline" | "modal";
}) {
  const toast = useToast();
  const { isSignedIn, userId } = useAuth();
  const [comments, setComments] = useState<Comment[]>([]);
  const [count, setCount] = useState(initialCount);
  // Tell the rest of the page (the card in the feed behind this viewer, the count beside the heart) when the count changes.
  // The first value came from the server just now: it is only shared when it differs from what the card showed. Every
  // later change is this person's own comment or delete, or a sync, and is always shared. A section the router hides and
  // shows again has the same count, so it shares nothing twice.
  const sharedCount = useRef<number | null>(null);
  useEffect(() => {
    if (sharedCount.current === count) return;
    const first = sharedCount.current === null;
    sharedCount.current = count;
    if (first) publishServerClipState(clipId, { commentsCount: count }, getViewerSeed(clipId));
    else publishClipState(clipId, { commentsCount: count });
  }, [clipId, count]);
  const [content, setContent] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  // How many replies are showing under each top-level comment. Replies start hidden behind "View N replies", and each
  // "Show more replies" adds one more page.
  const [shown, setShown] = useState<Record<string, number>>({});
  // Comments this person chose to hide (kept on this device), and the newest comment, which is scrolled into view.
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // The player of this clip (null under a photo post): read when a comment is timed, and jumped by a comment's time badge.
  const player = usePlayerController();
  // The second the new comment is tied to ("@ 0:05"), frozen when the person turns it on; null for an ordinary comment.
  const [stamp, setStamp] = useState<number | null>(null);
  // Everything needed to send a comment again, by its temporary id, for as long as it is on screen unsaved.
  const outgoing = useRef(new Map<string, Outgoing>());
  // Comments whose request is running (a second press of Retry cannot send a second request), and how many there are.
  const sending = useRef(new Set<string>());
  const tempCounter = useRef(0);
  // The image being attached to each composer ("new" for the main box, "reply-<id>" for a reply), and the large view.
  const [attachments, setAttachments] = useState<Record<string, Attachment>>({});
  const [attachmentErrors, setAttachmentErrors] = useState<Record<string, string>>({});
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const attachmentsRef = useRef(attachments);
  const attachmentToken = useRef(0);
  const countIdBase = useId();
  const [popped, setPopped] = useState<string | null>(null);
  // Comments whose like request is still running, so a second click cannot send a second request.
  const likeInFlight = useRef(new Set<string>());
  // Comments whose deletion request is still running, so a second click cannot send a second request.
  const deleteInFlight = useRef(new Set<string>());
  // Comments that appeared while the conversation was open (posted elsewhere), marked with a yellow line until seen.
  const [fresh, setFresh] = useState<Record<string, true>>({});
  const [liveNote, setLiveNote] = useState("");
  // What this device is changing right now (posting, editing, liking, deleting). A refresh that started before it, or is
  // answered while it runs, is older than what is on screen and is dropped (and tried again shortly).
  const [tracker] = useState(createMutationTracker);
  const commentsRef = useRef(comments);
  const replyToRef = useRef(replyTo);
  const editingRef = useRef(editing);
  const refreshRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void fetch(`/api/clips/${clipId}/comments`)
      .then((response) => response.json())
      .then((body: { comments?: Comment[] }) => {
        if (active) setComments(visibleComments(body.comments ?? []).map(withLikeDefaults));
      })
      .catch(() => {
        if (active) setLoadError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clipId, reloadKey]);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  useEffect(() => {
    commentsRef.current = comments;
    replyToRef.current = replyTo;
    editingRef.current = editing;
  });

  useEffect(
    () => () => {
      clearTimeout(refreshRetry.current);
      clearTimeout(noteTimer.current);
    },
    [],
  );

  // New, edited and deleted comments (and likes) from other people, or from this account on another device, arrive while
  // the conversation is open. The database says "something changed" (or a timer does), and the list is loaded again
  // through the same request as at the start; only what differs is changed on screen.
  async function refreshComments() {
    const startedAt = Date.now();
    const response = await fetch(`/api/clips/${clipId}/comments`, { cache: "no-store" }).catch(() => null);
    if (!response?.ok) return;
    const body = (await response.json().catch(() => null)) as { comments?: Comment[] } | null;
    if (!Array.isArray(body?.comments)) return;
    if (tracker.isStale(startedAt)) {
      clearTimeout(refreshRetry.current);
      refreshRetry.current = setTimeout(() => void refreshComments(), 1500);
      return;
    }
    const local = commentsRef.current;
    const result = mergeServerComments(local, visibleComments(body.comments).map(withLikeDefaults), { likes: likeInFlight.current, deletes: deleteInFlight.current });
    if (result.comments === local) return;
    setComments(result.comments);
    setCount((value) => Math.max(0, value + result.added.length - result.removed.length));
    if (result.removed.length > 0) {
      const gone = new Set(result.removed.map((item) => item.id));
      if (editingRef.current && gone.has(editingRef.current)) setEditing(null);
      const replying = replyToRef.current;
      if (replying && gone.has(replying)) {
        dropAttachment(`reply-${replying}`, { deleteUpload: true });
        setAttachmentError(`reply-${replying}`, "");
        setReplyTo(null);
        setReplyText("");
      }
    }
    if (result.added.length > 0) {
      const added = result.added;
      setShown((current) => revealAfterSync(current, local, result.comments, added));
      setFresh((current) => {
        const next = { ...current };
        for (const item of added) next[item.id] = true;
        return next;
      });
      setLiveNote(added.length === 1 ? "1 new comment" : `${added.length} new comments`);
      clearTimeout(noteTimer.current);
      noteTimer.current = setTimeout(() => setLiveNote(""), 4000);
    }
  }

  useLiveSync({
    enabled: Boolean(isSignedIn) && !loading && !loadError,
    name: `comments:${clipId}`,
    changes: commentChanges(clipId),
    onSync: () => void refreshComments(),
  });

  // Read after mount (the server cannot see browser storage) and again if a different account signs in.
  useEffect(() => {
    setHiddenIds(userId ? readHidden(browserStorage(), userId) : []);
  }, [userId]);

  // The comment list scrolls on its own, so a comment just posted is brought into view inside it.
  useEffect(() => {
    if (!justAdded) return;
    document.querySelector(`[data-comment-id="${justAdded}"]`)?.scrollIntoView({ block: "nearest" });
    setJustAdded(null);
  }, [justAdded, comments]);

  // When the viewer is closed (it is kept alive, hidden, so state would otherwise outlive it) or leaves the page, a photo
  // that was uploaded but not posted is deleted from storage and forgotten: nothing is left behind in R2, and a reopened
  // viewer never shows a preview whose file has been released or an id the server may have swept. Uploads still in
  // flight are invalidated here and delete themselves when they finish.
  useEffect(() => {
    const unsent = outgoing.current;
    return () => {
      const left = Object.values(attachmentsRef.current);
      attachmentsRef.current = {};
      attachmentToken.current += 1;
      for (const item of left) {
        URL.revokeObjectURL(item.previewUrl);
        if (item.mediaId) void fetch(`/api/comments/media/${item.mediaId}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
      }
      // A comment that did not go through keeps its photo for Retry; leaving the viewer lets that photo go as well. A comment
      // still being sent is left alone: if it is saved, the photo belongs to it.
      for (const [id, item] of unsent) {
        if (commentsRef.current.find((entry) => entry.id === id)?.post_status !== "failed" || !item.attached) continue;
        URL.revokeObjectURL(item.attached.previewUrl);
        if (item.attached.mediaId) void fetch(`/api/comments/media/${item.attached.mediaId}`, { method: "DELETE", keepalive: true }).catch(() => undefined);
      }
      unsent.clear();
      if (left.length > 0) {
        setAttachments({});
        setAttachmentErrors({});
      }
    };
  }, []);

  function setAttachmentError(key: string, message: string) {
    setAttachmentErrors((current) => {
      const next = { ...current };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  }

  function dropAttachment(key: string, { deleteUpload }: { deleteUpload: boolean }) {
    const item = attachmentsRef.current[key];
    if (!item) return;
    URL.revokeObjectURL(item.previewUrl);
    const { [key]: _gone, ...rest } = attachmentsRef.current;
    void _gone;
    attachmentsRef.current = rest;
    setAttachments((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    // An image that was uploaded but not posted is deleted from storage; the server also sweeps any that are left.
    if (deleteUpload && item.mediaId) void fetch(`/api/comments/media/${item.mediaId}`, { method: "DELETE" }).catch(() => undefined);
  }

  async function pickImage(key: string, file: File) {
    setAttachmentError(key, "");
    const prepared = await prepareImage(file, commentImagePrepare);
    if (!prepared.ok) {
      setAttachmentError(key, prepared.error);
      return;
    }
    await startUpload(key, prepared.image);
  }

  /** Records the image as pending, sends it to storage with the presigned URL, and marks it ready to post. */
  async function startUpload(key: string, image: PreparedImage) {
    const token = ++attachmentToken.current;
    const previewUrl = URL.createObjectURL(image.file);
    const base = { token, previewUrl, width: image.width, height: image.height, image };
    // Kept in the ref at once (the state mirror only catches up after a render) so every check below sees it.
    attachmentsRef.current = { ...attachmentsRef.current, [key]: { ...base, state: "uploading" } };
    setAttachments((current) => ({ ...current, [key]: { ...base, state: "uploading" } }));
    const stillWanted = () => attachmentsRef.current[key]?.token === token;
    const forget = (id: string) => void fetch(`/api/comments/media/${id}`, { method: "DELETE" }).catch(() => undefined);
    const update = (change: Partial<Attachment>) => {
      attachmentsRef.current = attachmentsRef.current[key]?.token === token ? { ...attachmentsRef.current, [key]: { ...attachmentsRef.current[key], ...change } } : attachmentsRef.current;
      setAttachments((current) => (current[key]?.token === token ? { ...current, [key]: { ...current[key], ...change } } : current));
    };
    let mediaId: string | undefined;
    try {
      const started = await fetch("/api/comments/media/initiate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mimeType: image.mime, size: image.file.size, width: image.width, height: image.height }),
      });
      if (!started.ok) throw new Error(await apiErrorMessage(started, "Could not start the upload."));
      const body = (await started.json()) as { mediaId: string; uploadUrl: string; headers: Record<string, string> };
      mediaId = body.mediaId;
      if (!stillWanted()) return forget(mediaId);
      update({ mediaId });
      let sent: Response;
      try {
        sent = await fetch(body.uploadUrl, { method: "PUT", headers: body.headers, body: image.file });
      } catch {
        throw new Error("Could not reach photo storage. Check your connection and retry.");
      }
      if (!sent.ok) throw new Error(sent.status === 403 ? "The upload link expired. Retry." : "Could not upload the photo. Retry.");
      // The person may have removed the photo or closed the viewer while it was uploading.
      if (!stillWanted()) return forget(mediaId);
      update({ state: "ready" });
    } catch (caught) {
      if (mediaId) forget(mediaId);
      if (!stillWanted()) return;
      update({ state: "failed", mediaId: undefined });
      setAttachmentError(key, caught instanceof Error ? caught.message : "Could not upload the photo. Retry.");
    }
  }

  /** Uploads the same (already prepared) image again after a failed upload, without choosing the file again. */
  function retryImage(key: string) {
    const item = attachmentsRef.current[key];
    if (!item || item.state !== "failed") return;
    setAttachmentError(key, "");
    URL.revokeObjectURL(item.previewUrl);
    void startUpload(key, item.image);
  }

  function removeImage(key: string) {
    setAttachmentError(key, "");
    dropAttachment(key, { deleteUpload: true });
  }

  /** Takes the photo out of a box without deleting it or letting go of its preview: it now belongs to the comment being sent. */
  function detachAttachment(key: string) {
    const { [key]: _gone, ...rest } = attachmentsRef.current;
    void _gone;
    attachmentsRef.current = rest;
    setAttachments((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function toggleStamp() {
    if (stamp !== null) {
      setStamp(null);
      return;
    }
    const at = normalizeClipSeconds(player?.current?.currentTime());
    if (at !== null) setStamp(at);
  }

  /**
   * The box is emptied and the comment appears in the list at once, as "Posting…" (and the count goes up). The request then
   * runs on its own: success swaps in the saved comment, failure keeps the comment on screen as "Failed to post" with Retry,
   * so what was written is never lost.
   */
  function submit(parentId: string | null, text: string, key: string) {
    const trimmed = text.trim();
    const attached = attachments[key]?.state === "ready" ? attachments[key] : null;
    if (!trimmed && !attached) return;
    // A reply that is only the @name filled in by Reply has nothing to say yet.
    const answered = parentId ? comments.find((item) => item.id === parentId) : null;
    if (!attached && answered && trimmed === replyPrefill(answered.username).trim()) return;
    tempCounter.current += 1;
    const tempId = `temp-${tempCounter.current}`;
    const seconds = parentId ? null : stamp;
    const optimistic: Comment = {
      id: tempId,
      parent_id: parentId,
      content: trimmed,
      created_at: new Date().toISOString(),
      clip_seconds: seconds,
      post_status: "posting",
      deleted: false,
      is_own: true,
      likes_count: 0,
      liked: false,
      username: viewer?.username ?? "",
      display_name: viewer?.displayName ?? "You",
      avatar_url: viewer?.avatarUrl ?? null,
      media: attached?.mediaId ? { id: attached.mediaId, width: attached.width, height: attached.height, url: attached.previewUrl } : null,
    };
    outgoing.current.set(tempId, { parentId, text: trimmed, attached, seconds });
    // The box is ready for the next comment right now, not when the server answers.
    if (parentId) {
      setReplyText("");
      setReplyTo(null);
    } else {
      setContent("");
      setStamp(null);
    }
    if (attached) detachAttachment(key);
    setAttachmentError(key, "");
    setComments((current) => [...current, optimistic]);
    setJustAdded(tempId);
    // A reply the person just wrote must be in view, so the whole conversation it joins opens.
    const rootId = parentId ? threadRootId(comments, parentId) : null;
    if (rootId) setShown((current) => ({ ...current, [rootId]: Infinity }));
    setCount((value) => value + 1);
    void send(tempId);
  }

  /** Sends the comment with this temporary id (the first time, or again after "Retry"). One request per comment at a time. */
  async function send(tempId: string) {
    const entry = outgoing.current.get(tempId);
    if (!entry || sending.current.has(tempId)) return;
    sending.current.add(tempId);
    const { parentId, text, attached, seconds } = entry;
    const endMutation = tracker.begin();
    const fail = (message: string, lostImage: boolean, refused = false) => {
      // Not saved: it no longer counts, and stays on screen to be sent again or discarded.
      if (lostImage) outgoing.current.set(tempId, { ...entry, attached: null });
      setComments((current) => withPostStatus(lostImage ? current.map((item) => (item.id === tempId ? { ...item, media: null } : item)) : current, tempId, "failed", message, refused));
      setCount((value) => Math.max(0, value - 1));
    };
    try {
      const response = await fetch(`/api/clips/${clipId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text, parentId, ...(attached?.mediaId ? { mediaId: attached.mediaId } : {}), ...(seconds !== null ? { clipSeconds: seconds } : {}) }),
      });
      if (!response.ok) {
        const refused = ((await response.clone().json().catch(() => null)) as { code?: string } | null)?.code === "mention_not_allowed";
        const message = await apiErrorMessage(response, "Could not post the comment.");
        if (refused) {
          // Naming someone who does not allow @mentions from you: nothing was saved and the photo is still uploaded. The
          // comment waits on screen, with its text, for Edit (which puts it back in the box) or Discard.
          fail(message, false, true);
          toast(message, "error");
          return;
        }
        // The server deletes the image only when the comment was refused for good; for a busy or unreachable server it
        // keeps it, so Retry sends it again. A photo that is gone is not sent: with no text there is nothing left to send.
        const lostImage = Boolean(attached) && !isRetryableCommentFailure(response.status);
        if (lostImage) URL.revokeObjectURL(attached!.previewUrl);
        if (lostImage && !text) {
          outgoing.current.delete(tempId);
          setComments((current) => current.filter((item) => item.id !== tempId));
          setCount((value) => Math.max(0, value - 1));
        } else {
          fail(lostImage ? `${message} The photo was not attached; Retry posts the text only.` : message, lostImage);
        }
        toast(message, "error");
        return;
      }
      const saved = (await response.json()) as {
        id: string;
        content: string;
        parent_id: string | null;
        created_at: string;
        comments_count: number;
        clip_seconds?: number | null;
        media?: Comment["media"];
      };
      outgoing.current.delete(tempId);
      setComments((current) =>
        current.some((item) => item.id === saved.id)
          ? current.filter((item) => item.id !== tempId)
          : withPostStatus(
              current.map((item) => (item.id === tempId ? { ...item, ...saved, clip_seconds: normalizeClipSeconds(saved.clip_seconds ?? seconds), media: saved.media ?? null, is_own: true, deleted: false } : item)),
              saved.id,
              undefined,
            ),
      );
      // The server's total does not include the other comments still on their way from this device.
      const others = [...sending.current].filter((id) => id !== tempId).length;
      setCount(countAfterSave(saved.comments_count, others));
      // The image is now part of the comment (shown from its signed URL), so the local preview is let go.
      if (attached) URL.revokeObjectURL(attached.previewUrl);
    } catch {
      // Nothing is known about whether the server saw the request, so the image is kept for another try.
      fail("Check your connection and try again.", false);
      toast("Could not post the comment. Check your connection.", "error");
    } finally {
      endMutation();
      sending.current.delete(tempId);
    }
  }

  /** Sends a comment that did not go through again, from what was kept: nothing is retyped. */
  function retryPost(tempId: string) {
    if (sending.current.has(tempId) || !outgoing.current.has(tempId)) return;
    setComments((current) => withPostStatus(current, tempId, "posting"));
    setCount((value) => value + 1);
    void send(tempId);
  }

  /** Puts a refused comment (see post_refused) back in its box, with its photo and time, so the @mention can be taken out. */
  function editRefused(tempId: string) {
    const entry = outgoing.current.get(tempId);
    if (!entry || sending.current.has(tempId)) return;
    const { parentId, text, attached, seconds } = entry;
    const key = parentId ? `reply-${parentId}` : "new";
    if ((parentId ? replyText : content).trim() !== "" || attachments[key]) {
      toast("Send or clear what you are writing first.", "error");
      return;
    }
    outgoing.current.delete(tempId);
    setComments((current) => current.filter((item) => item.id !== tempId));
    if (parentId) {
      setReplyTo(parentId);
      setReplyText(text);
    } else {
      setContent(text);
      setStamp(seconds);
    }
    if (attached) setAttachments((current) => ({ ...current, [key]: attached }));
  }

  /** Gives up on a comment that did not go through. Its photo, uploaded but never posted, is deleted from storage. */
  function discardPost(tempId: string) {
    const entry = outgoing.current.get(tempId);
    if (sending.current.has(tempId)) return;
    outgoing.current.delete(tempId);
    setComments((current) => current.filter((item) => item.id !== tempId));
    if (entry?.attached) {
      URL.revokeObjectURL(entry.attached.previewUrl);
      if (entry.attached.mediaId) void fetch(`/api/comments/media/${entry.attached.mediaId}`, { method: "DELETE" }).catch(() => undefined);
    }
  }

  async function saveEdit(id: string) {
    const trimmed = draft.trim();
    if (!trimmed) return;
    const previous = comments;
    const current = comments.find((item) => item.id === id);
    // Saving the same text changes nothing, so it is not marked Edited.
    if (current && (current.content ?? "") === trimmed) {
      setEditing(null);
      return;
    }
    setComments((list) => list.map((item) => (item.id === id ? { ...item, content: trimmed, edited_at: new Date().toISOString() } : item)));
    setEditing(null);
    const endMutation = tracker.begin();
    try {
      const response = await fetch(`/api/comments/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: trimmed }),
      }).catch(() => null);
      if (!response?.ok) {
        setComments(previous);
        toast(response ? await apiErrorMessage(response, "Could not edit the comment.") : "Could not edit the comment. Check your connection.", "error");
        return;
      }
      const body = (await response.json().catch(() => null)) as { edited_at?: string | null } | null;
      if (body?.edited_at) setComments((list) => list.map((item) => (item.id === id ? { ...item, edited_at: body.edited_at } : item)));
    } finally {
      endMutation();
    }
  }

  async function toggleLike(id: string) {
    if (likeInFlight.current.has(id)) return;
    const current = comments.find((item) => item.id === id);
    if (!current) return;
    const previous = { liked: current.liked, likes_count: current.likes_count };
    const next = !previous.liked;
    likeInFlight.current.add(id);
    const endMutation = tracker.begin();
    setComments((list) => withLike(list, id, next));
    setPopped(next ? id : null);
    try {
      const response = await fetch(`/api/comments/${id}/like`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desired: next }),
      }).catch(() => null);
      if (!response?.ok) {
        // Put back this comment's previous like state only, then say why. A refused like (the comment is gone, or
        // no longer visible) also reloads the list so it matches the server.
        setComments((list) => withLikeState(list, id, previous));
        toast(response ? await apiErrorMessage(response, "Could not update the like.") : "Could not update the like. Check your connection.", "error");
        if (response && (response.status === 403 || response.status === 404)) setReloadKey((value) => value + 1);
        return;
      }
      const body = (await response.json().catch(() => null)) as { liked?: boolean; likesCount?: number } | null;
      if (body && typeof body.liked === "boolean" && typeof body.likesCount === "number") {
        setComments((list) => withLikeState(list, id, { liked: body.liked as boolean, likes_count: body.likesCount as number }));
      }
    } finally {
      endMutation();
      likeInFlight.current.delete(id);
    }
  }

  async function remove(id: string) {
    setDeleting(null);
    if (deleteInFlight.current.has(id)) return;
    // The comment and every reply beneath it go together (the database deletes them in one step).
    const { removed } = removeSubtree(comments, id);
    if (removed.length === 0) return;
    const ids = removed.map((item) => item.id);
    for (const removedId of ids) deleteInFlight.current.add(removedId);
    const endMutation = tracker.begin();

    setComments((current) => removeSubtree(current, id).remaining);
    setCount((value) => Math.max(0, value - removed.length));
    if (editing && ids.includes(editing)) setEditing(null);
    if (replyTo && ids.includes(replyTo)) {
      setReplyTo(null);
      setReplyText("");
    }

    try {
      const response = await fetch(`/api/comments/${id}`, { method: "DELETE" }).catch(() => null);
      if (!response?.ok) {
        // Put back exactly what was removed, then say why. If the comment is already gone or is not the viewer's,
        // reload the list so it matches the server.
        setComments((current) => restoreComments(current, removed));
        setCount((value) => value + removed.length);
        toast(response ? await apiErrorMessage(response, "Could not delete the comment.") : "Could not delete the comment. Check your connection.", "error");
        if (response && (response.status === 403 || response.status === 404)) setReloadKey((value) => value + 1);
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { comments_count?: number; removed_ids?: string[] };
      if (Array.isArray(body.removed_ids)) {
        const gone = new Set(body.removed_ids);
        setComments((current) => current.filter((item) => !gone.has(item.id)));
      }
      if (typeof body.comments_count === "number") setCount(body.comments_count);
    } finally {
      endMutation();
      for (const removedId of ids) deleteInFlight.current.delete(removedId);
    }
  }

  function setHidden(id: string, hide: boolean) {
    if (!userId) return;
    const next = withHidden(hiddenIds, id, hide);
    setHiddenIds(next);
    writeHidden(browserStorage(), userId, next);
    if (hide && replyTo === id) {
      dropAttachment(`reply-${id}`, { deleteUpload: true });
      setAttachmentError(`reply-${id}`, "");
      setReplyTo(null);
      setReplyText("");
    }
    // The menu button is replaced by the one in the other state, so keyboard focus is moved onto it.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-comment-menu="${id}"] button`)?.focus());
  }

  // Shows the next page of replies under a top-level comment and moves keyboard focus to the first one that appeared.
  function showReplies(rootId: string, thread: Comment[]) {
    const before = Math.min(shown[rootId] ?? 0, thread.length);
    const next = nextRevealCount(before, thread.length);
    setShown((current) => ({ ...current, [rootId]: next }));
    const firstNew = thread[before]?.id;
    if (firstNew) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-comment-id="${firstNew}"] button`)?.focus());
  }

  const deletingReplies = deleting ? Math.max(0, subtreeIds(comments, deleting).size - 1) : 0;
  const roots = comments.filter((item) => !item.parent_id);
  const byId = new Map(comments.map((item) => [item.id, item]));

  function renderComment(comment: Comment, depth: number) {
    // Every reply to a top-level comment, at any depth, is in one flat list under it (oldest first); replies themselves
    // have no list of their own.
    const thread = depth === 0 ? threadReplies(comments, comment.id) : [];
    const visible = thread.slice(0, shown[comment.id] ?? 0);
    const hasThread = thread.length > 0;
    const canAct = !comment.id.startsWith("temp-");
    const stampAt = normalizeClipSeconds(comment.clip_seconds);
    const posting = comment.post_status === "posting";
    const failed = comment.post_status === "failed";
    const avatar = depth === 0 ? 36 : 28;
    // A reply to another reply starts with that person's @name, because it sits in the same list as the reply it answers.
    const answered = depth > 0 && comment.parent_id ? byId.get(comment.parent_id) : undefined;
    // (Not when the text already starts with it: Reply puts the @name in the box, and it is written into the comment.)
    const mention = answered?.parent_id && !startsWithMention(comment.content, answered.username) ? answered : null;
    // Only other people's comments can be hidden, and only by a signed-in viewer (the choice is kept per account).
    const isHidden = Boolean(isSignedIn) && !comment.is_own && hiddenIds.includes(comment.id);
    const menuButtonClass = "flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent-text";
    return (
      <li key={comment.id} data-comment-id={comment.id} className={cn(depth > 0 && "thread-reply")}>
        <div aria-busy={posting || undefined} className={cn("relative flex gap-3", depth === 0 ? "px-4 pt-3 md:px-5" : "pt-3", depth === 0 && !hasThread && "pb-3")}>
          {fresh[comment.id] ? (
            <FreshBar
              onDone={() =>
                setFresh((current) => {
                  const next = { ...current };
                  delete next[comment.id];
                  return next;
                })
              }
              className={cn("absolute bottom-2 top-3 w-[3px] rounded-full bg-accent", depth === 0 ? "left-0" : "-left-2")}
            />
          ) : null}
          <div className="flex flex-col items-center">
            <ProfileHoverLink username={comment.username} href={`/profile/${comment.username}`} tabIndex={-1} aria-hidden="true" className="rounded-full">
              <Avatar src={comment.avatar_url} name={comment.display_name} size={avatar} />
            </ProfileHoverLink>
            {hasThread || replyTo === comment.id ? <span className="mt-2 w-0.5 flex-1 rounded-full bg-line" /> : null}
          </div>
          <div className={cn("min-w-0 flex-1 transition-opacity", posting && "opacity-60")}>
            {isHidden ? (
              <div className="flex items-center gap-1">
                <p className="rounded-full bg-card px-3 py-1.5 text-sm text-muted">This comment was hidden.</p>
                <span data-comment-menu={comment.id} className="shrink-0">
                  <ActionMenu
                    floating
                    label="Comment options"
                    title="Unhide and report"
                    items={[
                      { label: "Unhide comment", icon: Eye, onSelect: () => setHidden(comment.id, false) },
                      { label: "Report comment", icon: Flag, onSelect: () => setReporting(comment.id) },
                    ]}
                    buttonClassName={menuButtonClass}
                  >
                    <MoreHorizontal aria-hidden="true" className="h-5 w-5" />
                  </ActionMenu>
                </span>
              </div>
            ) : (
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 text-sm leading-5">
                  <ProfileHoverLink username={comment.username} href={`/profile/${comment.username}`} className="font-semibold hover:underline">{comment.display_name}</ProfileHoverLink>
                  {stampAt !== null ? (
                    <>
                      {" "}
                      <span className="inline-block align-baseline">
                        {player ? (
                          <button
                            type="button"
                            onClick={() => player.current?.seek(stampAt)}
                            aria-label={`Jump to ${formatClipTime(stampAt)} in the video`}
                            title={`Jump to ${formatClipTime(stampAt)}`}
                            className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold tabular-nums text-accent-text hover:brightness-110 focus-visible:outline-2 focus-visible:outline-accent-text"
                          >
                            @ {formatClipTime(stampAt)}
                          </button>
                        ) : (
                          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold tabular-nums text-accent-text">@ {formatClipTime(stampAt)}</span>
                        )}
                      </span>
                    </>
                  ) : null}
                  {posting ? (
                    <span className="text-muted"> · Posting…</span>
                  ) : failed ? (
                    <span className="font-medium text-danger"> · Failed to post</span>
                  ) : (
                    <span className="text-muted"> · <RelativeTime value={comment.created_at} />{comment.edited_at ? " · Edited" : ""}</span>
                  )}
                </p>
                {canAct && comment.is_own && editing !== comment.id ? (
                  <span data-comment-menu={comment.id} className="shrink-0">
                    <ActionMenu
                      floating
                      label="Comment options"
                      title="Edit or delete this"
                      items={[
                        { label: "Edit", icon: Pencil, onSelect: () => { setEditing(comment.id); setDraft(comment.content ?? ""); } },
                        { label: "Delete", icon: Trash2, danger: true, onSelect: () => setDeleting(comment.id) },
                      ]}
                      buttonClassName={cn(menuButtonClass, "-mt-1.5", depth === 0 && "-mr-1.5")}
                    >
                      <MoreHorizontal aria-hidden="true" className="h-5 w-5" />
                    </ActionMenu>
                  </span>
                ) : null}
                {canAct && !comment.is_own && isSignedIn ? (
                  <span data-comment-menu={comment.id} className="shrink-0">
                    <ActionMenu
                      floating
                      label="Comment options"
                      title="Hide and report"
                      items={[
                        { label: "Hide comment", icon: EyeOff, onSelect: () => setHidden(comment.id, true) },
                        { label: "Report comment", icon: Flag, onSelect: () => setReporting(comment.id) },
                      ]}
                      buttonClassName={cn(menuButtonClass, "-mt-1.5", depth === 0 && "-mr-1.5")}
                    >
                      <MoreHorizontal aria-hidden="true" className="h-5 w-5" />
                    </ActionMenu>
                  </span>
                ) : null}
              </div>
            )}
            {isHidden ? null : editing === comment.id ? (
              <form action={() => void saveEdit(comment.id)} className="mt-2 space-y-2">
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={MAX_LENGTH}
                  rows={2}
                  aria-label="Edit comment"
                  autoFocus
                  onFocus={(event) => event.currentTarget.setSelectionRange(event.currentTarget.value.length, event.currentTarget.value.length)}
                  className={cn(inputClass, "resize-none")}
                />
                <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={!draft.trim()}>Save</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              </form>
            ) : (
              <>
                {comment.content || mention ? (
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-[15px] leading-6">
                    {mention ? (
                      <>
                        <ProfileHoverLink username={mention.username} href={`/profile/${mention.username}`} className="font-semibold text-accent-text hover:underline">@{mention.username}</ProfileHoverLink>{" "}
                      </>
                    ) : null}
                    {comment.content ? <LinkedText text={comment.content} mentions /> : null}
                  </p>
                ) : null}
                {comment.media ? (
                  brokenImages[comment.media.id] ? (
                    <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-xl bg-card px-3 py-2 text-xs text-muted">
                      <ImageOff aria-hidden="true" className="h-4 w-4" /> This photo is not available.
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setLightbox({ src: comment.media!.url, alt: `Photo from ${comment.display_name}` })}
                      aria-label={`View photo from ${comment.display_name}`}
                      className="mt-1.5 block max-w-full overflow-hidden rounded-xl border bg-card focus-visible:outline-2 focus-visible:outline-accent-text"
                    >
                      {/* Signed R2 URLs are per viewer and expire, so next/image optimisation does not apply. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={comment.media.url}
                        alt={`Photo from ${comment.display_name}`}
                        width={comment.media.width}
                        height={comment.media.height}
                        loading="lazy"
                        onError={() => setBrokenImages((current) => ({ ...current, [comment.media!.id]: true }))}
                        className="block h-auto max-h-72 w-auto max-w-full object-contain"
                      />
                    </button>
                  )
                ) : null}
                <LinkPreviewCard text={comment.content} enabled={Boolean(isSignedIn)} />
              </>
            )}
            {failed ? (
              <div role="alert" className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-danger" />
                {comment.post_error ? <span className="text-muted">{comment.post_error}</span> : null}
                <button
                  type="button"
                  onClick={() => (comment.post_refused ? editRefused(comment.id) : retryPost(comment.id))}
                  className="rounded-full border px-3 py-1 font-medium hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-text"
                >
                  {comment.post_refused ? "Edit" : "Retry"}
                </button>
                <button type="button" onClick={() => discardPost(comment.id)} className="rounded-full px-2 py-1 font-medium text-muted hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent-text">
                  Discard
                </button>
              </div>
            ) : null}
            {canAct && editing !== comment.id && !isHidden ? (
              <div className="-ml-2 mt-0.5 flex flex-wrap items-center text-xs">
                <button
                  type="button"
                  aria-label={commentLikeLabel(comment.liked)}
                  title={commentLikeLabel(comment.liked)}
                  aria-describedby={comment.likes_count > 0 ? `${countIdBase}-${comment.id}` : undefined}
                  onClick={() => void toggleLike(comment.id)}
                  className={cn("action-btn", comment.liked && "text-like hover:text-like")}
                >
                  <Heart
                    aria-hidden="true"
                    className={cn("h-4 w-4", popped === comment.id && comment.liked && "heart-pop")}
                    fill={comment.liked ? "currentColor" : "none"}
                  />
                  {comment.likes_count > 0 ? <span id={`${countIdBase}-${comment.id}`}>{formatCount(comment.likes_count)}</span> : null}
                </button>
                {isSignedIn ? (
                  <button type="button" onClick={() => { dropAttachment(`reply-${replyTo ?? ""}`, { deleteUpload: true }); setReplyTo(replyTo === comment.id ? null : comment.id); setReplyText(comment.is_own ? "" : replyPrefill(comment.username)); }} className="action-btn">
                    <MessageCircle aria-hidden="true" className="h-4 w-4" /> Reply
                  </button>
                ) : null}
              </div>
            ) : null}
            {replyTo === comment.id ? (
              <div className="mt-2">
                <CommentComposer
                  id={`reply-${comment.id}`}
                  label={`Reply to ${comment.display_name}`}
                  placeholder={`Reply to ${comment.display_name}…`}
                  value={replyText}
                  onChange={setReplyText}
                  onSubmit={() => submit(comment.id, replyText, `reply-${comment.id}`)}
                  pending={false}
                  blank={replyPrefill(comment.is_own ? "" : comment.username)}
                  maxLength={MAX_LENGTH}
                  submitLabel="Post reply"
                  autoFocus
                  onCancel={() => {
                    dropAttachment(`reply-${comment.id}`, { deleteUpload: true });
                    setAttachmentError(`reply-${comment.id}`, "");
                    setReplyTo(null);
                  }}
                  attachment={attachments[`reply-${comment.id}`] ?? null}
                  attachmentError={attachmentErrors[`reply-${comment.id}`]}
                  onPickImage={(file) => void pickImage(`reply-${comment.id}`, file)}
                  onRemoveImage={() => removeImage(`reply-${comment.id}`)}
                  onRetryImage={() => retryImage(`reply-${comment.id}`)}
                />
              </div>
            ) : null}
          </div>
        </div>
        {hasThread ? (
          <ul className="thread-replies pb-3 pl-[calc(1rem+36px)] md:pl-[calc(1.25rem+36px)]">
            {visible.map((item) => renderComment(item, 1))}
            {visible.length < thread.length ? (
              <li key="more" className="thread-reply thread-toggle">
                <button
                  type="button"
                  onClick={() => showReplies(comment.id, thread)}
                  className="-ml-1 inline-flex min-h-8 items-center rounded-md px-1 text-[13px] font-semibold text-muted hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-accent-text"
                >
                  {visible.length === 0 ? replyToggleLabel(thread.length) : "Show more replies"}
                  {visible.length > 0 ? <span className="sr-only">, {thread.length - visible.length} not shown yet</span> : null}
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
      </li>
    );
  }

  const modal = layout === "modal";
  const composerBox = viewer ? (
    <div className="flex items-start gap-2.5 px-4 py-3 md:px-5">
      <span className="mt-1 shrink-0">
        <Avatar src={viewer.avatarUrl} name={viewer.displayName} size={36} />
      </span>
      <div className="min-w-0 flex-1">
        <CommentComposer
          id="new-comment"
          label="Add a comment"
          placeholder="Add a comment…"
          value={content}
          onChange={setContent}
          onSubmit={() => submit(null, content, "new")}
          pending={false}
          maxLength={MAX_LENGTH}
          submitLabel="Post comment"
          attachment={attachments.new ?? null}
          attachmentError={attachmentErrors.new}
          onPickImage={(file) => void pickImage("new", file)}
          onRemoveImage={() => removeImage("new")}
          onRetryImage={() => retryImage("new")}
          timestamp={player ? { seconds: stamp, onToggle: toggleStamp } : undefined}
        />
      </div>
    </div>
  ) : (
    <div className="mx-4 my-3 flex items-center justify-between gap-3 rounded-xl bg-card px-4 py-3 md:mx-5">
      <p className="text-sm text-muted">Log in to join the conversation.</p>
      <Link href="/sign-in" className={buttonClasses({ size: "sm" })}>Log in</Link>
    </div>
  );

  return (
    <section id="comments" aria-labelledby="comments-title" className={modal ? "flex min-h-0 flex-1 flex-col" : "scroll-mt-28 border-t"}>
      <h2 id="comments-title" className={cn("px-4 pt-4 text-base font-bold md:px-5", modal && "shrink-0 pb-1")}>
        Comments <span className="font-normal text-muted">{count}</span>
      </h2>
      <p role="status" className="sr-only">{liveNote}</p>

      {modal ? null : composerBox}

      {/* The list scrolls on its own, so a long conversation never pushes "More clips" out of reach. In the modal it takes all the height there is. */}
      <div className={modal ? "comment-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain" : "comment-scroll max-h-[min(34rem,60dvh)] overflow-y-auto"}>
        {loading ? (
          <div className="space-y-4 px-4 py-3 md:px-5" role="status" aria-label="Loading comments">
            {[0, 1, 2].map((key) => (
              <div key={key} className="flex gap-3">
                <Skeleton className="h-9 w-9 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {loadError ? (
          <div role="alert" className="flex items-center justify-between gap-3 px-4 py-4 md:px-5">
            <p className="text-sm text-danger">Could not load comments.</p>
            <Button size="sm" variant="secondary" onClick={() => { setLoadError(false); setLoading(true); setReloadKey((value) => value + 1); }}>
              Try again
            </Button>
          </div>
        ) : null}
        {!loading && !loadError && roots.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted md:px-5">No comments yet. Start the conversation.</p>
        ) : null}
        <ul className="divide-y">{roots.map((comment) => renderComment(comment, 0))}</ul>
      </div>

      {/* In the modal the box is pinned under the list, where Facebook and X keep it, and clears the home bar on a phone. */}
      {modal ? <div className="shrink-0 border-t bg-background pb-[env(safe-area-inset-bottom)]">{composerBox}</div> : null}

      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this comment?"
        description={deletingReplies > 0 ? `This also deletes ${deletingReplies} ${deletingReplies === 1 ? "reply" : "replies"}. This cannot be undone.` : "This cannot be undone."}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="dangerSolid" onClick={() => deleting && void remove(deleting)}>Delete</Button>
          </>
        }
      />
      {lightbox ? <ImageLightbox src={lightbox.src} alt={lightbox.alt} onClose={() => setLightbox(null)} /> : null}
      {reporting ? <ReportDialog open onClose={() => setReporting(null)} targetId={reporting} targetType="comment" /> : null}
    </section>
  );
}
