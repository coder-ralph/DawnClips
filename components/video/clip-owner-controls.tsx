"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SelectMenu } from "@/components/ui/select-menu";
import { useToast } from "@/components/ui/toast";
import { apiErrorMessage } from "@/lib/api-client";

export type CommentsMode = "everyone" | "followers" | "disabled";

const commentModes = [
  { value: "everyone", label: "Everyone" },
  { value: "followers", label: "Followers only" },
  { value: "disabled", label: "Turned off" },
] as const;

export function CommentSettingsDialog({
  open,
  onClose,
  clipId,
  initialMode,
}: {
  open: boolean;
  onClose: () => void;
  clipId: string;
  initialMode: CommentsMode;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<CommentsMode>(initialMode);
  const [pending, setPending] = useState(false);
  const modeId = useId();
  const modeLabelId = useId();

  async function save() {
    setPending(true);
    try {
      const response = await fetch(`/api/clips/${clipId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commentsMode: mode }),
      });
      if (!response.ok) {
        toast(await apiErrorMessage(response, "Could not update comments."), "error");
        return;
      }
      toast("Comment settings updated");
      onClose();
    } catch {
      toast("Could not update comments. Check your connection.", "error");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Who can comment?"
      description="Applies to this clip only. Existing comments stay visible."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={pending} onClick={() => void save()}>Save</Button>
        </>
      }
    >
      <label id={modeLabelId} htmlFor={modeId} className="block text-sm font-medium text-foreground">Comments</label>
      <div className="mt-1.5">
        <SelectMenu
          id={modeId}
          labelledBy={modeLabelId}
          name="commentsMode"
          defaultValue={mode}
          options={commentModes}
          onChange={(value) => setMode(value as CommentsMode)}
        />
      </div>
    </Dialog>
  );
}

export function DeleteClipDialog({
  open,
  onClose,
  clipId,
  onDeleted,
  photo = false,
}: {
  open: boolean;
  onClose: () => void;
  clipId: string;
  onDeleted: () => void;
  /** A photo post: the wording says photos instead of a video. */
  photo?: boolean;
}) {
  const toast = useToast();
  const [pending, setPending] = useState(false);

  async function remove() {
    setPending(true);
    try {
      const response = await fetch(`/api/clips/${clipId}`, { method: "DELETE" });
      if (!response.ok) {
        toast(await apiErrorMessage(response, "Could not delete the clip."), "error");
        return;
      }
      toast(photo ? "Post deleted" : "Clip deleted");
      onClose();
      onDeleted();
    } catch {
      toast("Could not delete the clip. Check your connection.", "error");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={photo ? "Delete this post?" : "Delete this clip?"}
      description={
        photo
          ? "The photos, their likes and the comments (with any images in them) are removed. This cannot be undone."
          : "The video, its likes and its comments are removed. This cannot be undone."
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{photo ? "Keep post" : "Keep clip"}</Button>
          <Button variant="dangerSolid" loading={pending} onClick={() => void remove()}>Delete</Button>
        </>
      }
    />
  );
}
