"use client";

import { Check, ChevronLeft, ChevronRight, Trash2, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/**
 * A larger view of one photo of the post being written, with previous and next, "Set as cover" and "Remove". It is a
 * native modal <dialog> opened on top of the composer, so Escape closes only this view. The photo is picked by its key,
 * so it stays the one on screen when the order changes (making it the cover moves it to the front).
 */
export function PhotoPreviewDialog({
  photos,
  activeKey,
  onChange,
  onClose,
  onSetCover,
  onRemove,
}: {
  photos: Array<{ key: number; preview: string }>;
  activeKey: number;
  onChange: (key: number) => void;
  onClose: () => void;
  onSetCover: (key: number) => void;
  onRemove: (key: number) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const index = photos.findIndex((photo) => photo.key === activeKey);
  const photo = photos[index];
  const isCover = index === 0;

  useEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    if (!photo) onClose();
  }, [photo, onClose]);

  if (!photo) return null;

  function go(step: -1 | 1) {
    const next = photos[index + step];
    if (next) onChange(next.key);
  }

  return (
    <dialog
      ref={ref}
      aria-label={`Photo ${index + 1} of ${photos.length}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") go(-1);
        else if (event.key === "ArrowRight") go(1);
      }}
      className="m-auto max-h-dvh max-w-[100vw] overflow-visible bg-transparent p-0 backdrop:bg-black/85"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close preview"
        autoFocus
        className="fixed right-3 top-3 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
      >
        <X aria-hidden="true" className="h-5 w-5" />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photo.preview} alt={`Photo ${index + 1}`} className="block max-h-[80dvh] max-w-[96vw] rounded-lg object-contain" />

      {index > 0 ? (
        <button
          type="button"
          onClick={() => go(-1)}
          aria-label="Previous photo"
          className="fixed left-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
        >
          <ChevronLeft aria-hidden="true" className="h-6 w-6" />
        </button>
      ) : null}
      {index < photos.length - 1 ? (
        <button
          type="button"
          onClick={() => go(1)}
          aria-label="Next photo"
          className="fixed right-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black"
        >
          <ChevronRight aria-hidden="true" className="h-6 w-6" />
        </button>
      ) : null}

      <div className="fixed inset-x-0 bottom-0 z-10 flex items-center justify-center gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        <span className="rounded-full bg-black/70 px-3 py-1.5 text-sm tabular-nums text-white" aria-live="polite">
          {index + 1} / {photos.length}
        </span>
        <button
          type="button"
          onClick={() => onSetCover(photo.key)}
          disabled={isCover}
          className={cn(
            "flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold",
            isCover ? "bg-accent text-accent-fg" : "bg-white text-black hover:bg-white/90",
          )}
        >
          {isCover ? <Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} /> : null}
          {isCover ? "Cover photo" : "Set as cover"}
        </button>
        <button
          type="button"
          onClick={() => onRemove(photo.key)}
          aria-label="Remove this photo"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-black/70 text-white hover:bg-danger"
        >
          <Trash2 aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
    </dialog>
  );
}
