"use client";

import { AtSign, Bell, Check, CheckCheck, Heart, Images, MessageCircle, Play, Reply, UserPlus, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FollowButton } from "@/components/social/follow-button";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { RelativeTime } from "@/components/ui/relative-time";
import { PageHeader } from "@/components/ui/page-container";
import { useToast } from "@/components/ui/toast";
import { groupNotificationsByTime } from "@/lib/notification-groups";
import { type Notice } from "@/lib/notification-details-core";
import { beginLocalChange, mergeNotifications, refreshIsStale } from "@/lib/notification-sync";
import { clipPath } from "@/lib/routes";
import { NOTIFICATIONS_CHANGED_EVENT } from "@/lib/ui-events";
import { clearUnread, decrementUnread, getUnread, setUnread } from "@/lib/unread-store";
import { cn } from "@/lib/utils";

function noticeLabel(item: Notice) {
  const subject = item.clip_kind === "photo" ? "photo post" : "clip";
  if (item.type === "like") return `liked your ${subject}`;
  if (item.type === "comment") return `commented on your ${subject}`;
  return labels[item.type];
}

const LIST_PAGE = 30;

const labels: Record<Notice["type"], string> = {
  like: "liked your clip",
  comment: "commented on your clip",
  reply: "replied to your comment",
  follow: "started following you",
  comment_like: "liked your comment",
  mention_post: "mentioned you in a post",
  mention_comment: "mentioned you in a comment",
};

const icons: Record<Notice["type"], { icon: LucideIcon; className: string }> = {
  like: { icon: Heart, className: "bg-like text-background" },
  comment_like: { icon: Heart, className: "bg-like text-background" },
  comment: { icon: MessageCircle, className: "bg-accent text-accent-fg" },
  reply: { icon: Reply, className: "bg-accent text-accent-fg" },
  follow: { icon: UserPlus, className: "bg-foreground text-background" },
  mention_post: { icon: AtSign, className: "bg-accent text-accent-fg" },
  mention_comment: { icon: AtSign, className: "bg-accent text-accent-fg" },
};

function noticeHref(item: Notice) {
  if (item.type === "follow") return item.username ? `/profile/${item.username}` : "/notifications";
  if (!item.reference_id) return "/notifications";
  const target = { id: item.reference_id, kind: item.clip_kind };
  // A like and a mention in a post open the post; the others (and a mention in a comment) open its comments.
  return item.type === "like" || item.type === "mention_post" ? clipPath(target) : clipPath(target, "#comments");
}

/** Comment notifications get a Reply shortcut to the thread (the row itself opens the same place). */
const repliable = new Set<Notice["type"]>(["comment", "reply", "mention_comment"]);

const noSubscription = () => () => undefined;

/** The post a notification is about, as a 48px square. A picture that is missing or fails to load becomes a quiet placeholder. */
function PostThumb({ src, kind }: { src?: string | null; kind?: "video" | "photo" | null }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt="" width={48} height={48} loading="lazy" decoding="async" onError={() => setFailed(true)} className="h-12 w-12 shrink-0 rounded-lg border bg-card object-cover" />
    );
  }
  const Placeholder = kind === "photo" ? Images : Play;
  return (
    <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border bg-card text-muted">
      <Placeholder className="h-5 w-5" />
    </span>
  );
}

function NotificationRow({ item, onRead }: { item: Notice; onRead: (id: string) => void }) {
  const href = noticeHref(item);
  const { icon: Icon, className } = icons[item.type];
  const name = item.display_name ?? "Someone";
  const label = noticeLabel(item);
  const open = () => {
    if (!item.is_read) onRead(item.id);
  };
  return (
    <li className={cn("relative transition-colors hover:bg-hover", !item.is_read && "bg-accent-soft before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent")}>
      {/* The whole row is one link. Everything that can be pressed on its own (time, mark as read, Reply, follow) sits above it. */}
      <Link
        href={href}
        onClick={open}
        aria-label={`Open notification: ${name} ${label}`}
        className="absolute inset-0 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-text"
      />
      <div className="pointer-events-none relative flex items-center gap-3 px-4 py-3 md:px-5">
        <span className="relative shrink-0">
          <Avatar src={item.avatar_url} name={name} size={44} />
          <span className={cn("absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-background", className)}>
            <Icon aria-hidden="true" className="h-3 w-3" fill={item.type === "like" || item.type === "comment_like" ? "currentColor" : "none"} />
          </span>
        </span>
        <div className="min-w-0 flex-1 text-[15px] leading-5">
          <p className="break-words">
            <span className="font-semibold">{name}</span> {label}{" "}
            {/* The time and the unread dot wrap as one piece, so the dot never ends up alone on a line. */}
            <span className="whitespace-nowrap text-sm text-muted">
              <span className="pointer-events-auto relative z-10">
                <RelativeTime value={item.created_at} compact />
              </span>
              {!item.is_read ? (
                <button
                  type="button"
                  onClick={() => onRead(item.id)}
                  aria-label={`Mark notification from ${name} as read`}
                  className="pointer-events-auto relative z-10 -my-1 ml-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full align-middle hover:bg-active"
                >
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-accent-text" />
                </button>
              ) : null}
            </span>
          </p>
          {item.snippet ? <p className="mt-0.5 line-clamp-2 break-words text-sm text-muted">{item.snippet}</p> : null}
          {repliable.has(item.type) ? (
            <Link
              href={href}
              onClick={open}
              className="pointer-events-auto relative z-10 -mb-1.5 mt-0.5 inline-flex min-h-8 items-center text-xs font-semibold text-muted hover:text-foreground"
            >
              Reply
            </Link>
          ) : null}
        </div>
        {item.type === "follow" ? (
          item.actor_id ? (
            <span className="pointer-events-auto relative z-10 shrink-0">
              <FollowButton profileId={item.actor_id} following={item.following === true} size="sm" followLabel="Follow back" name={name} />
            </span>
          ) : null
        ) : item.clip_kind ? (
          <PostThumb key={item.thumbnail_url ?? "none"} src={item.thumbnail_url} kind={item.clip_kind} />
        ) : null}
      </div>
    </li>
  );
}

export function NotificationList({ initial }: { initial: Notice[] }) {
  const toast = useToast();
  const [items, setItems] = useState(initial);
  const [pending, setPending] = useState(false);
  const unread = items.filter((item) => !item.is_read).length;
  // The bucket a row falls into depends on the viewer's time zone, which the server does not know. Until the page is in
  // the browser the rows are one plain list; then the headers appear (the same approach as the profile Comments tab).
  const inBrowser = useSyncExternalStore(noSubscription, () => true, () => false);
  const groups = useMemo(() => (inBrowser ? groupNotificationsByTime(items) : null), [inBrowser, items]);

  // When the whole inbox is on screen, the list is the truth for the badge: start the bars from it. A longer inbox
  // (more than one page) keeps the server's count, which also counts what is not loaded here.
  useEffect(() => {
    if (initial.length < LIST_PAGE) setUnread(initial.filter((item) => !item.is_read).length);
  }, [initial]);

  // Another device or tab read, or received, notifications: load the list again. Anything read here in the meantime
  // stays read (reading is one-way), and an answer that is older than what was just done on this device is dropped.
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    let active = true;
    async function reload() {
      const startedAt = Date.now();
      const response = await fetch("/api/notifications", { cache: "no-store" }).catch(() => null);
      if (!active || !response?.ok) return;
      const body = (await response.json().catch(() => null)) as { notifications?: Notice[] } | null;
      if (!active || !Array.isArray(body?.notifications)) return;
      if (refreshIsStale(startedAt)) {
        clearTimeout(retry.current);
        retry.current = setTimeout(() => void reload(), 1500);
        return;
      }
      const fresh = body.notifications;
      setItems((current) => mergeNotifications(current, fresh));
    }
    const onChanged = () => void reload();
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
    return () => {
      active = false;
      clearTimeout(retry.current);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onChanged);
    };
  }, []);

  async function mark(id?: string) {
    // One notification is counted once: reading it again (a click on the row and then the dot) does nothing.
    if (id && items.find((item) => item.id === id)?.is_read !== false) return;
    if (!id && unread === 0 && getUnread() === 0) return;
    const previous = items;
    const previousBadge = getUnread();
    setItems((current) => current.map((item) => (!id || item.id === id ? { ...item, is_read: true } : item)));
    if (id) decrementUnread();
    else clearUnread();
    if (!id) setPending(true);
    const endLocalChange = beginLocalChange();
    try {
      const response = await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : {}),
        keepalive: true,
      });
      if (!response.ok) throw new Error("failed");
    } catch {
      setItems(previous);
      setUnread(previousBadge);
      toast("Could not update notifications.", "error");
    } finally {
      endLocalChange();
      setPending(false);
    }
  }

  const markOne = (id: string) => void mark(id);

  return (
    <>
      {/* Left: how many are new. Centre: the title. Right: the one action. Nothing sits under the bar, so the list starts right below it. */}
      <PageHeader
        title="Notifications"
        leading={
          unread > 0 ? (
            <span className="rounded-full bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent-text">{unread > 99 ? "99+" : unread} new</span>
          ) : null
        }
        actions={
          unread > 0 ? (
            <Button size="sm" variant="secondary" loading={pending} onClick={() => void mark()} aria-label="Mark all as read" className="max-sm:w-9 max-sm:px-0">
              {pending ? null : <CheckCheck aria-hidden="true" className="h-4 w-4" />}
              <span className="hidden sm:inline">Mark all as read</span>
            </Button>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-muted">
              <Check aria-hidden="true" className="h-4 w-4" />
              <span className="hidden sm:inline">All caught up</span>
              <span className="sr-only sm:hidden">All caught up</span>
            </span>
          )
        }
      />
      <p role="status" className="sr-only">
        {unread > 0 ? `${unread} unread ${unread === 1 ? "notification" : "notifications"}` : "You are all caught up."}
      </p>
      {items.length === 0 ? (
        <EmptyState icon={Bell} title="No notifications yet" body="Likes, comments, mentions and new followers will show up here." />
      ) : groups ? (
        <div className="pb-6">
          {groups.map((group, index) => (
            <section key={group.key} aria-labelledby={`notifications-${group.key}`} className={cn(index > 0 && "mt-1 border-t")}>
              <h2 id={`notifications-${group.key}`} className="px-4 pb-1 pt-4 text-base font-bold md:px-5">
                {group.label}
              </h2>
              <ul>
                {group.items.map((item) => (
                  <NotificationRow key={item.id} item={item} onRead={markOne} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <ul className="pt-2">
          {items.map((item) => (
            <NotificationRow key={item.id} item={item} onRead={markOne} />
          ))}
        </ul>
      )}
    </>
  );
}
