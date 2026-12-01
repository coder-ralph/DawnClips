"use client";

import { Heart, Image as ImageIcon, MessageCircle, Play, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Avatar } from "@/components/ui/avatar";
import { buttonClasses } from "@/components/ui/button";
import { LinkedText } from "@/components/ui/linked-text";
import { LoadingImage } from "@/components/ui/loading-image";
import { RelativeTime } from "@/components/ui/relative-time";
import {
  commentCounts,
  commentTarget,
  filterComments,
  groupCommentsByTime,
  pluralCount,
  type CommentFilter,
  type ProfileComment,
} from "@/lib/profile-comments";
import { formatRelativeTime } from "@/lib/video";
import { cn } from "@/lib/utils";

type Person = { displayName: string; username: string; avatarUrl: string | null };

const emptyText: Record<CommentFilter, string> = {
  all: "No comments yet.",
  clip: "No comments on clips yet.",
  post: "No comments on photo posts yet.",
};

const noSubscription = () => () => undefined;

/** The clip's thumbnail or the post's first photo, or a play / picture mark when there is none (or it will not load). */
function Thumb({ item, size }: { item: ProfileComment; size: "sm" | "md" }) {
  const [failed, setFailed] = useState(false);
  const box = size === "sm" ? "h-11 w-11" : "h-12 w-12";
  return (
    <span className={cn("relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-card", box)}>
      {item.thumbnailUrl && !failed ? (
        <LoadingImage
          src={item.thumbnailUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          spinnerLabel="Loading thumbnail"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : item.kind === "video" ? (
        <span className="flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-black/60 text-white">
          <Play aria-hidden="true" className="h-3 w-3 translate-x-[0.5px] fill-current" />
        </span>
      ) : (
        <ImageIcon aria-hidden="true" className="h-4 w-4 text-muted" />
      )}
    </span>
  );
}

function KindBadge({ kind, className }: { kind: ProfileComment["kind"]; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded border px-1.5 py-0.5 align-middle text-[10.5px] leading-none",
        kind === "video" ? "border-accent/25 bg-accent-soft font-semibold text-accent-text" : "bg-hover font-medium text-muted",
        className,
      )}
    >
      {kind === "video" ? "Clip" : "Post"}
    </span>
  );
}

function Stats({ item }: { item: ProfileComment }) {
  return (
    <div className="flex items-center gap-3.5">
      <span className="inline-flex items-center gap-1">
        <Heart aria-hidden="true" className="h-3.5 w-3.5" />
        <span aria-label={pluralCount(item.likes, "like", "likes")}>{item.likes}</span>
      </span>
      <span className="inline-flex items-center gap-1">
        <MessageCircle aria-hidden="true" className="h-3.5 w-3.5" />
        <span aria-label={pluralCount(item.replies, "reply", "replies")}>{item.replies}</span>
      </span>
    </div>
  );
}

/**
 * One comment. The whole row opens the thread preview through a button laid under the content (so links inside the
 * comment, the time and "Jump to thread" stay real, separate controls and nothing interactive is nested in a button).
 */
function CommentRow({ item, onOpen }: { item: ProfileComment; onOpen: () => void }) {
  const target = commentTarget(item);
  return (
    <li className="group relative -mx-2.5 rounded-xl px-2.5 py-3 transition-colors focus-within:bg-hover hover:bg-hover sm:-mx-3 sm:px-3">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open the thread: ${target.text}`}
        className="absolute inset-0 cursor-pointer rounded-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-text"
      />
      <div className="pointer-events-none relative flex items-start gap-3 sm:gap-3.5">
        <Thumb item={item} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="min-w-0 text-[12.5px] leading-snug text-muted">
              Commented on{" "}
              <span className="font-semibold text-foreground">{target.quoted ? `“${target.text}”` : target.text}</span>{" "}
              <KindBadge kind={item.kind} className="ml-0.5" />
            </p>
            <span className="pointer-events-auto relative mt-0.5 shrink-0 text-xs text-muted">
              <RelativeTime value={item.createdAt} />
            </span>
          </div>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-foreground [&_a]:pointer-events-auto">
            {item.body ? <LinkedText text={item.body} mentions /> : "Photo"}
          </p>
          <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted">
            <Stats item={item} />
            <Link
              href={item.href}
              className="pointer-events-auto relative shrink-0 font-medium text-accent-text hover:underline focus-visible:underline [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"
            >
              Jump to thread →
            </Link>
          </div>
        </div>
      </div>
    </li>
  );
}

/** The thread preview: the post or clip a comment is on, and the comment under it, with a way to open the whole thread. */
function ThreadDialog({ item, person, onClose }: { item: ProfileComment; person: Person; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const target = commentTarget(item);

  useEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
    // Closing hands focus back to the row that opened it.
    return () => node?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === ref.current) onClose();
      }}
      className="dialog w-[min(calc(100vw-2rem),32rem)] overflow-hidden"
    >
      <div className="flex items-center justify-between border-b px-5 py-3.5">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "rounded px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide",
              item.kind === "video" ? "bg-accent-soft text-accent-text" : "bg-hover text-muted",
            )}
          >
            {item.kind === "video" ? "Clip" : "Post"}
          </span>
          <h2 id={titleId} className="text-[13px] font-medium text-muted">
            Thread context
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent-text"
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </div>

      <div className="space-y-4 p-5">
        <div className="flex items-start gap-3 rounded-xl border bg-card/60 p-3.5">
          <Thumb item={item} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              {item.owner.username ? <span className="truncate font-semibold text-foreground">@{item.owner.username}</span> : null}
              {item.owner.username && item.clipCreatedAt ? <span aria-hidden="true">·</span> : null}
              {item.clipCreatedAt ? <span className="shrink-0">{formatRelativeTime(item.clipCreatedAt)}</span> : null}
            </div>
            <h3 className="mt-0.5 break-words text-[14.5px] font-semibold leading-snug text-foreground">{target.quoted ? target.text : `Untitled ${item.kind === "photo" ? "photo post" : "clip"}`}</h3>
            {item.description ? <p className="mt-1 line-clamp-3 whitespace-pre-line break-words text-[12.5px] text-muted">{item.description}</p> : null}
          </div>
        </div>

        <div className="ml-4 border-l-2 border-accent-text/70 pl-5">
          <div className="rounded-xl border border-accent/25 bg-accent-soft p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Avatar src={person.avatarUrl} name={person.displayName} size={24} />
                <span className="truncate text-[13px] font-semibold text-foreground">{person.displayName}</span>
                <span className="truncate text-xs text-muted">@{person.username}</span>
              </div>
              <span className="shrink-0 text-[11.5px] text-muted">{formatRelativeTime(item.createdAt)}</span>
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
              {item.body ? <LinkedText text={item.body} mentions /> : "Photo"}
            </p>
            <div className="mt-2.5 flex items-center gap-4 text-xs text-muted">
              <span className="inline-flex items-center gap-1">
                <Heart aria-hidden="true" className="h-3.5 w-3.5" />
                {pluralCount(item.likes, "like", "likes")}
              </span>
              <span className="inline-flex items-center gap-1">
                <MessageCircle aria-hidden="true" className="h-3.5 w-3.5" />
                {pluralCount(item.replies, "reply", "replies")}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button type="button" onClick={onClose} className={buttonClasses({ variant: "secondary" })}>
            Close
          </button>
          <Link href={item.href} onClick={onClose} className={buttonClasses()}>
            Open full thread →
          </Link>
        </div>
      </div>
    </dialog>
  );
}

/**
 * The profile Comments tab: filter pills with counts (All / On Clips / On Posts), a "Group by time" switch, and the
 * comments as quiet rows. Grouping uses the viewer's own calendar days, so it is worked out in the browser; until then
 * the list is shown without headings.
 */
export function ProfileComments({ items, person }: { items: ProfileComment[]; person: Person }) {
  const [filter, setFilter] = useState<CommentFilter>("all");
  const [grouped, setGrouped] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  // A post or clip opens over this page as an overlay, so this component stays mounted while the address changes. The
  // preview is closed whenever the path changes, so it never stays on top of the post or clip that was just opened.
  const pathname = usePathname();
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setOpenId(null);
  }
  const inBrowser = useSyncExternalStore(noSubscription, () => true, () => false);
  const switchId = useId();

  const counts = commentCounts(items);
  const visible = useMemo(() => filterComments(items, filter), [items, filter]);
  const groups = useMemo(() => (inBrowser && grouped ? groupCommentsByTime(visible) : null), [inBrowser, grouped, visible]);
  const open = items.find((item) => item.id === openId) ?? null;

  const pills: Array<{ id: CommentFilter; label: string; count: number }> = [
    { id: "all", label: "All comments", count: counts.all },
    { id: "clip", label: "On Clips", count: counts.clip },
    { id: "post", label: "On Posts", count: counts.post },
  ];

  return (
    <section aria-label="Comments" className="px-4 pb-8 pt-4 md:px-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter comments" className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
          {pills.map((pill) => {
            const active = filter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(pill.id)}
                className={cn(
                  "shrink-0 rounded-full px-3 py-1.5 text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text",
                  active ? "bg-pill-active font-semibold text-pill-active-fg" : "border bg-card/60 font-medium text-foreground hover:border-line-strong hover:bg-hover",
                )}
              >
                {pill.label} <span className={active ? "opacity-80" : "opacity-70"}>({pill.count})</span>
              </button>
            );
          })}
        </div>

        <label htmlFor={switchId} className="inline-flex shrink-0 cursor-pointer select-none items-center gap-2">
          <span className="text-xs font-medium text-muted">Group by time</span>
          <span className="relative inline-flex h-5 w-9 shrink-0">
            <input
              id={switchId}
              type="checkbox"
              role="switch"
              checked={grouped}
              onChange={(event) => setGrouped(event.target.checked)}
              className="peer absolute inset-0 h-full w-full cursor-pointer appearance-none rounded-full bg-line-strong transition-colors checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4"
            />
          </span>
        </label>
      </div>

      {visible.length === 0 ? (
        <p className="py-12 text-center text-sm text-muted">{emptyText[filter]}</p>
      ) : groups ? (
        <div className="space-y-5">
          {groups.map((group) => (
            <section key={group.key} aria-label={group.label}>
              <h2 className="mb-1.5 select-none text-xs font-semibold text-muted">{group.label}</h2>
              <ul className="space-y-0.5">
                {group.items.map((item) => (
                  <CommentRow key={item.id} item={item} onOpen={() => setOpenId(item.id)} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <ul className="space-y-0.5">
          {visible.map((item) => (
            <CommentRow key={item.id} item={item} onOpen={() => setOpenId(item.id)} />
          ))}
        </ul>
      )}

      {open ? <ThreadDialog item={open} person={person} onClose={() => setOpenId(null)} /> : null}
    </section>
  );
}
