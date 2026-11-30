"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";
import { HeroCombobox } from "@/components/upload/hero-combobox";
import { PostTextFields } from "@/components/upload/post-text-fields";
import { apiErrorMessage } from "@/lib/api-client";
import { POST_DESCRIPTION_MAX, POST_TITLE_MAX, clipTextLength, editWindowMs, formatCountdown } from "@/lib/clip-text";
import { useNow } from "@/lib/use-now";

export type ClipPatch = { title: string; description: string; heroTags: string[]; editedAt: string };

/**
 * Edit a post's text and hero tags. A video can be edited for 15 minutes after publishing (the database enforces the
 * window, so the countdown is only a convenience). A photo post can be edited at any time and its caption may be empty;
 * its photos, their order, likes, comments and date are never touched by this dialog.
 */
export function EditClipDialog({
  open,
  onClose,
  clipId,
  title,
  description,
  heroTags,
  editableUntil,
  photo = false,
  onEdited,
}: {
  open: boolean;
  onClose: () => void;
  clipId: string;
  title: string;
  description: string;
  heroTags: string[];
  editableUntil: string | null;
  photo?: boolean;
  onEdited: (patch: ClipPatch) => void;
}) {
  const toast = useToast();
  const labelId = useId();
  const [titleText, setTitleText] = useState(title);
  const [descriptionText, setDescriptionText] = useState(description);
  const [tags, setTags] = useState(heroTags);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const now = useNow(editableUntil, open);
  const left = now === null ? null : editWindowMs(editableUntil, now);
  const expired = !photo && left === 0;
  const cleanTitle = titleText.trim();
  const cleanDescription = descriptionText.trim();
  // A field saved under the earlier, longer limits (a title up to 120, a longer description) may stay exactly as it is;
  // it only has to fit the limit once it is changed. The database applies the same rule to the saved post.
  const titleKept = cleanTitle === title.trim();
  const descriptionKept = cleanDescription === description.trim();
  const titleMax = titleKept ? Math.max(POST_TITLE_MAX, clipTextLength(cleanTitle)) : POST_TITLE_MAX;
  const descriptionMax = descriptionKept ? Math.max(POST_DESCRIPTION_MAX, clipTextLength(cleanDescription)) : POST_DESCRIPTION_MAX;
  const overLimit = clipTextLength(cleanTitle) > titleMax || clipTextLength(cleanDescription) > descriptionMax;
  const needsTitle = !photo && !cleanTitle;
  const dirty = !titleKept || !descriptionKept || tags.join() !== heroTags.join();

  // Start from the latest saved text each time the dialog opens (state reset during render, not in an effect).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTitleText(title);
      setDescriptionText(description);
      setTags(heroTags);
      setError("");
    }
  }

  function requestClose() {
    if (dirty && !pending) setConfirmDiscard(true);
    else onClose();
  }

  async function save() {
    if (needsTitle) {
      setError("A clip needs a title.");
      return;
    }
    if (clipTextLength(cleanTitle) > titleMax) {
      setError(`Keep the title under ${POST_TITLE_MAX} characters.`);
      return;
    }
    if (clipTextLength(cleanDescription) > descriptionMax) {
      setError(`Keep the description under ${POST_DESCRIPTION_MAX} characters.`);
      return;
    }
    setPending(true);
    setError("");
    try {
      const response = await fetch(`/api/clips/${clipId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: cleanTitle, description: cleanDescription, heroTags: tags }),
      });
      if (!response.ok) {
        setError(await apiErrorMessage(response, "Could not save your changes."));
        return;
      }
      const body = (await response.json()) as { edited_at?: string | null };
      toast(photo ? "Post updated" : "Clip updated");
      onEdited({
        title: cleanTitle,
        description: cleanDescription,
        heroTags: tags,
        editedAt: body.edited_at ?? new Date().toISOString(),
      });
      onClose();
    } catch {
      setError("Could not save your changes. Check your connection.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Modal open={open} onRequestClose={requestClose} labelledBy={labelId}>
        <header className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b px-3">
          <div>
            <button type="button" onClick={requestClose} className="rounded-full px-3 py-2 text-[15px] hover:bg-hover">Cancel</button>
          </div>
          <h2 id={labelId} className="text-base font-bold">{photo ? "Edit post" : "Edit clip"}</h2>
          <div />
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
          <p className={expired ? "text-sm text-danger" : "text-sm text-muted"} role={expired ? "alert" : undefined}>
            {photo
              ? "You can edit the title and description at any time. The photos and their order cannot be changed here."
              : expired
                ? "The 15-minute edit window has closed."
                : left === null
                  ? "You can edit for 15 minutes after posting."
                  : `You can edit for 15 minutes after posting. Time left: ${formatCountdown(left)}.`}
          </p>
          <PostTextFields
            idPrefix={labelId}
            title={titleText}
            onTitleChange={setTitleText}
            description={descriptionText}
            onDescriptionChange={setDescriptionText}
            titleMax={titleMax}
            descriptionMax={descriptionMax}
            titlePlaceholder={photo ? "Add a title (optional)" : "What's your highlight?"}
            descriptionPlaceholder={photo ? "Add a description (optional). Type @ to mention someone." : undefined}
            disabled={expired}
            autoFocus
          />
          <HeroCombobox selected={tags} onChange={setTags} disabled={expired} />
          {error ? <p role="alert" className="rounded-xl bg-danger-soft px-3.5 py-3 text-sm text-danger">{error}</p> : null}
        </div>
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3">
          <p className="text-sm text-muted">Likes, comments and views stay the same.</p>
          <Button onClick={() => void save()} loading={pending} disabled={!dirty || needsTitle || overLimit || expired}>Done</Button>
        </footer>
      </Modal>
      <Dialog
        open={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        title="Discard edit?"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDiscard(false)}>Keep editing</Button>
            <Button
              variant="dangerSolid"
              onClick={() => {
                setConfirmDiscard(false);
                onClose();
              }}
            >
              Discard
            </Button>
          </>
        }
      />
    </>
  );
}
