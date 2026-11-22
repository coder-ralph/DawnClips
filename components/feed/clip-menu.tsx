"use client";

import { useAuth } from "@clerk/nextjs";
import {
  Ban,
  BarChart3,
  Bookmark,
  BookmarkX,
  Code2,
  Flag,
  Link2,
  MessageSquareOff,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Tags,
  Trash2,
  Undo2,
  UserMinus,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { EditClipDialog, type ClipPatch } from "@/components/clip/edit-clip-dialog";
import { EmbedDialog } from "@/components/clip/embed-dialog";
import { InsightsDialog } from "@/components/clip/insights-dialog";
import { ReportDialog } from "@/components/feed/report-clip";
import { BlockDialog } from "@/components/social/relationship-dialogs";
import { muteRestrictItems, useRelationshipActions } from "@/components/social/relationship-actions";
import { ActionMenu, type MenuItem } from "@/components/ui/action-menu";
import { useToast } from "@/components/ui/toast";
import { CommentSettingsDialog, DeleteClipDialog, type CommentsMode } from "@/components/video/clip-owner-controls";
import { apiErrorMessage } from "@/lib/api-client";
import { editWindowMs, formatCountdown } from "@/lib/clip-text";
import { useNow } from "@/lib/use-now";
import { clipPath } from "@/lib/routes";

type Dialogs = "report" | "block" | "comments" | "delete" | "edit" | "embed" | "insights" | null;

export type MenuClip = {
  id: string;
  userId: string;
  username: string;
  title: string;
  description: string;
  heroTags: string[];
  visibility?: "public" | "unlisted" | "private";
  editableUntil?: string | null;
  /** A photo post has no embed, insights, edit, pin or moments; its menu keeps copy link, save, comments, delete and report. */
  kind?: "video" | "photo";
};

/**
 * The "⋯" menu on a clip. Everyone: copy link, embed code, save. Creators also
 * get Insights, Edit (15 minutes for a video, any time for a photo post), Pin to profile, moments, comment settings
 * and delete. Other viewers get mute, restrict, unfollow (when they follow the author), report and block. What the
 * author is to the viewer (followed, muted, restricted, blocked) comes from the shared relationship store, so the menu
 * never offers an action that contradicts the current state and every card by the same author agrees.
 */
export function ClipMenu({
  clip,
  isOwn,
  commentsMode = "everyone",
  blocked = false,
  following = false,
  muted = false,
  restricted = false,
  saved = false,
  pinned = false,
  onSavedChange,
  onPinnedChange,
  onEdited,
  onDeleted,
}: {
  clip: MenuClip;
  isOwn: boolean;
  commentsMode?: CommentsMode;
  blocked?: boolean;
  /** The viewer's state with the author as rendered by the server; later changes come from the shared store. */
  following?: boolean;
  muted?: boolean;
  restricted?: boolean;
  saved?: boolean;
  pinned?: boolean;
  onSavedChange?: (saved: boolean) => void;
  onPinnedChange?: (pinned: boolean) => void;
  onEdited?: (patch: ClipPatch) => void;
  onDeleted?: () => void;
}) {
  const { id: clipId, userId: authorId, username } = clip;
  const photo = clip.kind === "photo";
  const isPublic = (clip.visibility ?? "public") === "public";
  const router = useRouter();
  const toast = useToast();
  const { isSignedIn } = useAuth();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const actions = useRelationshipActions({ id: authorId, username }, { following, muted, restricted, blocked });
  const { relationship } = actions;
  const now = useNow(clip.editableUntil, Boolean(isSignedIn && isOwn));
  const windowLeft = now === null ? null : editWindowMs(clip.editableUntil, now);
  const canEdit = Boolean(isOwn && clip.editableUntil && (windowLeft === null ? true : windowLeft > 0));
  const close = () => setDialog(null);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(new URL(clipPath({ id: clipId, kind: clip.kind }), window.location.origin).toString());
      toast("Link copied");
    } catch {
      toast("Could not copy the link", "error");
    }
  }

  async function toggleSaved() {
    const next = !saved;
    try {
      const response = await fetch(`/api/clips/${clipId}/bookmark`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desired: next }),
      });
      if (!response.ok) {
        toast(await apiErrorMessage(response, "Could not update the bookmark."), "error");
        return;
      }
      onSavedChange?.(next);
      toast(next ? "Saved to your bookmarks" : "Removed from your bookmarks");
    } catch {
      toast("Could not update the bookmark. Check your connection.", "error");
    }
  }

  async function togglePinned() {
    const next = !pinned;
    try {
      const response = await fetch(`/api/clips/${clipId}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ desired: next }),
      });
      if (!response.ok) {
        toast(await apiErrorMessage(response, "Could not update your pinned clip."), "error");
        return;
      }
      onPinnedChange?.(next);
      toast(next ? "Pinned to your profile" : "Unpinned from your profile");
      router.refresh();
    } catch {
      toast("Could not update your pinned clip. Check your connection.", "error");
    }
  }

  const items: MenuItem[] = [];
  if (isSignedIn && isOwn && !photo) {
    items.push(
      { label: "Insights", icon: BarChart3, onSelect: () => setDialog("insights") },
      {
        label: "Edit",
        icon: Pencil,
        disabled: !canEdit,
        meta: !clip.editableUntil ? undefined : windowLeft === null ? "15:00" : windowLeft > 0 ? formatCountdown(windowLeft) : "Closed",
        onSelect: () => setDialog("edit"),
      },
    );
  }
  if (isSignedIn && isOwn && photo) {
    // A photo post's caption can be edited at any time; its photos cannot be changed here.
    items.push({ label: "Edit post", icon: Pencil, onSelect: () => setDialog("edit") });
  }
  items.push({ label: "Copy link", icon: Link2, separatorBefore: items.length > 0, onSelect: () => void copyLink() });
  if (isPublic && !photo) items.push({ label: "Get embed code", icon: Code2, onSelect: () => setDialog("embed") });
  if (isSignedIn) {
    items.push({
      label: saved ? "Unsave" : "Save",
      icon: saved ? BookmarkX : Bookmark,
      separatorBefore: true,
      onSelect: () => void toggleSaved(),
    });
  }
  if (isSignedIn && isOwn) {
    if (isPublic && !photo) {
      items.push({ label: pinned ? "Unpin from profile" : "Pin to profile", icon: pinned ? PinOff : Pin, onSelect: () => void togglePinned() });
    }
    if (!photo) items.push({ label: "Tag moments", icon: Tags, href: `/clip/${clipId}#moments` });
    items.push(
      { label: "Comment settings", icon: MessageSquareOff, onSelect: () => setDialog("comments") },
      { label: photo ? "Delete post" : "Delete clip", icon: Trash2, danger: true, separatorBefore: true, onSelect: () => setDialog("delete") },
    );
  } else if (isSignedIn) {
    // Blocked is the strongest state: nothing else is offered next to Unblock (the database ended any follow, mute and restrict).
    if (!relationship.blocked) {
      items.push(...muteRestrictItems(username, relationship, actions, true));
      if (relationship.following) {
        items.push({ label: `Unfollow @${username}`, icon: UserMinus, onSelect: () => void actions.unfollow() });
      }
    }
    items.push(
      { label: photo ? "Report post" : "Report clip", icon: Flag, danger: true, separatorBefore: true, onSelect: () => setDialog("report") },
      {
        label: relationship.blocked ? `Unblock @${username}` : `Block @${username}`,
        icon: relationship.blocked ? Undo2 : Ban,
        danger: !relationship.blocked,
        onSelect: () => setDialog("block"),
      },
    );
  }

  return (
    <>
      <ActionMenu
        label={photo ? "More post options" : "More video options"}
        items={items}
        buttonClassName="-mr-2 flex h-9 w-9 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-foreground"
      >
        <MoreHorizontal aria-hidden="true" className="h-5 w-5" />
      </ActionMenu>
      {dialog === "report" ? <ReportDialog open onClose={close} targetId={clipId} targetType="clip" noun={photo ? "post" : "clip"} /> : null}
      {dialog === "comments" ? <CommentSettingsDialog open onClose={close} clipId={clipId} initialMode={commentsMode} /> : null}
      {dialog === "delete" ? (
        <DeleteClipDialog open onClose={close} clipId={clipId} photo={photo} onDeleted={onDeleted ?? (() => router.replace("/"))} />
      ) : null}
      {dialog === "embed" ? <EmbedDialog open onClose={close} clipId={clipId} title={clip.title} /> : null}
      {dialog === "insights" ? <InsightsDialog open onClose={close} clipId={clipId} title={clip.title} /> : null}
      {dialog === "edit" ? (
        <EditClipDialog
          open
          onClose={close}
          clipId={clipId}
          title={clip.title}
          description={clip.description}
          heroTags={clip.heroTags}
          editableUntil={clip.editableUntil ?? null}
          photo={photo}
          onEdited={(patch) => {
            if (onEdited) onEdited(patch);
            else router.refresh();
          }}
        />
      ) : null}
      {dialog === "block" ? (
        <BlockDialog
          username={username}
          blocked={relationship.blocked}
          pending={actions.blocking}
          onClose={close}
          onConfirm={() => void actions.setBlocked(!relationship.blocked).then((changed) => changed && close())}
        />
      ) : null}
    </>
  );
}
