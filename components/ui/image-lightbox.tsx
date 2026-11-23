"use client";

import { X } from "lucide-react";
import { useEffect, useRef } from "react";

/**
 * A larger view of one image. It is a native modal <dialog>, so Escape closes only this view (the post viewer behind it
 * ignores Escape while a dialog is open), focus stays inside it, and a click outside the image closes it.
 * `round` is for profile photos: a large circle, with the close button at the top left.
 */
export function ImageLightbox({ src, alt, onClose, round = false }: { src: string; alt: string; onClose: () => void; round?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
    return () => node?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label={alt}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
      className="m-auto max-h-dvh max-w-[100vw] overflow-visible bg-transparent p-0 backdrop:bg-black/85"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close photo"
        autoFocus
        className={`fixed top-3 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/70 text-white hover:bg-black ${round ? "left-3" : "right-3"}`}
      >
        <X aria-hidden="true" className="h-5 w-5" />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        className={round ? "block aspect-square h-[min(86vw,28rem,80dvh)] w-[min(86vw,28rem,80dvh)] rounded-full object-cover" : "block max-h-[92dvh] max-w-[96vw] rounded-lg object-contain"}
      />
    </dialog>
  );
}
