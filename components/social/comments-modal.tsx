"use client";

import { X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CommentSection, type CommentViewer } from "@/components/social/comment-section";
import { Modal } from "@/components/ui/modal";
import { ToastProvider } from "@/components/ui/toast";
import { pauseAllPlayers } from "@/components/video/video-player";
import { keyboardInset } from "@/lib/keyboard-inset";
import { navigatesAway } from "@/lib/modal-links";
import { OPEN_COMMENTS_EVENT, type CommentsTarget } from "@/lib/ui-events";

/**
 * What a feed card's Comment button opens: the conversation on its own, without the video or photo viewer. A centred
 * dialog on a wide screen, a sheet rising from the bottom on a phone. The box to write in is focused as it opens, and
 * stays pinned under the list. The viewer (opening the clip or photo itself) is a separate thing and is not involved.
 *
 * It lives in the app shell and is opened by an event (lib/ui-events.ts), so Home, Explore, Saved and the profile tabs
 * all share one modal and behave the same. Because the shell stays mounted across navigations, the modal closes itself
 * whenever the route changes (a name, avatar or @mention in the conversation, the bottom navigation, Back/Forward) and as
 * soon as a link inside it is followed, so it never stays floating over the next page.
 */
export function CommentsModalHost({ viewer }: { viewer: CommentViewer | null }) {
  const [target, setTarget] = useState<CommentsTarget | null>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();

  // Close when the route changes. Adjusting state while rendering (rather than in an effect) closes it in the same render
  // that shows the new route, so the dialog never paints over the next page. Closing also unmounts the panel, which drops
  // its reply/edit/composer state and the keyboard offset.
  const pathname = usePathname();
  const [seenPathname, setSeenPathname] = useState(pathname);
  if (seenPathname !== pathname) {
    setSeenPathname(pathname);
    setOpen(false);
  }

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<CommentsTarget>).detail;
      if (!detail?.clipId) return;
      // Tells the card that the request was taken, so it does not fall back to opening the viewer.
      event.preventDefault();
      // A card's video autoplays while it is on screen; it must not keep playing behind the conversation.
      pauseAllPlayers();
      setTarget(detail);
      setOpen(true);
    };
    window.addEventListener(OPEN_COMMENTS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_COMMENTS_EVENT, onOpen);
  }, []);

  const close = useCallback(() => setOpen(false), []);
  if (!target) return null;

  const noun = target.kind === "photo" ? "post" : "clip";
  return (
    <Modal
      open={open}
      onRequestClose={close}
      labelledBy={titleId}
      className="max-sm:mb-[var(--kb,0px)] max-sm:mt-auto max-sm:h-[min(85dvh,calc(100dvh-var(--kb,0px)-0.5rem))] max-sm:rounded-b-none max-sm:rounded-t-2xl sm:h-[min(44rem,calc(100dvh-2rem))] sm:w-[min(calc(100vw-2rem),36rem)]"
    >
      {/* Its own toasts: the page's sit underneath a modal dialog, so an error here would never be seen. */}
      <ToastProvider>
        <CommentsPanel key={target.clipId} target={target} viewer={viewer} titleId={titleId} noun={noun} onClose={close} />
      </ToastProvider>
    </Modal>
  );
}

function CommentsPanel({
  target,
  viewer,
  titleId,
  noun,
  onClose,
}: {
  target: CommentsTarget;
  viewer: CommentViewer | null;
  titleId: string;
  noun: string;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);

  // Ready to type: the dialog is only opened after this renders, so the box is focused once it is on screen. The first text
  // box in the panel is the one for a new comment (a reply or an edit only exists once someone asks for it). Signed out,
  // there is no box and the dialog keeps the browser's own first focus.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => root.current?.querySelector("textarea")?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // On a phone the keyboard covers the bottom of the page, and the sheet sits at the bottom. Lift the sheet by the amount
  // covered, so the box stays just above the keyboard (the dialog reads it as --kb).
  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = root.current?.closest("dialog");
    if (!viewport || !dialog) return;
    const update = () => dialog.style.setProperty("--kb", `${keyboardInset(window.innerHeight, viewport)}px`);
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      dialog.style.removeProperty("--kb");
    };
  }, []);

  // The page does not change under an open comment modal until someone follows a link in it. The route-change rule above
  // covers that, but a link to the page already open changes nothing there, so a followed link closes the modal directly.
  const closeOnLink = (event: React.MouseEvent<HTMLElement>) => {
    const link = (event.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
    if (!link) return;
    const clicked = { href: link.href, target: link.target, download: link.hasAttribute("download") };
    if (navigatesAway(event, clicked, window.location.href)) onClose();
  };

  return (
    <div ref={root} onClick={closeOnLink} className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b py-2 pl-4 pr-2">
        <h2 id={titleId} className="min-w-0 truncate text-base font-bold">
          {target.authorName}&apos;s {noun}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close comments"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-foreground"
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </header>
      <CommentSection layout="modal" clipId={target.clipId} initialCount={target.count} viewer={viewer} />
    </div>
  );
}
