"use client";

import { AtSign, Bell, Heart, MessageCircle, Reply, UserPlus, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { RelativeTime } from "@/components/ui/relative-time";
import { PageHeader } from "@/components/ui/page-container";
import { useToast } from "@/components/ui/toast";
import { beginLocalChange, mergeNotifications, refreshIsStale } from "@/lib/notification-sync";
import { clipPath } from "@/lib/routes";
import { NOTIFICATIONS_CHANGED_EVENT } from "@/lib/ui-events";
import { clearUnread, decrementUnread, getUnread, setUnread } from "@/lib/unread-store";
import { cn } from "@/lib/utils";

type Notice = {
  id: string;
  type: "like" | "comment" | "reply" | "follow" | "comment_like" | "mention_post" | "mention_comment";
  /** The clip or photo post for every type except follow; for follow, the follower. */
  reference_id: string | null;
  /** For comment_like and mention_comment: the comment that was liked or that mentions you. */
  comment_id?: string | null;
  /** For every type except follow: whether the clip is a video or a photo post. */
  clip_kind?: "video" | "photo" | null;
  is_read: boolean;
  created_at: string;
  username: string | null;
  display_name: string | null;
  avatar_url?: string | null;
};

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

export function NotificationList({ initial }: { initial: Notice[] }) {
  const toast = useToast();
  const [items, setItems] = useState(initial);
  const [pending, setPending] = useState(false);
  const unread = items.filter((item) => !item.is_read).length;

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

  return (
    <>
      <PageHeader
        title="Notifications"
        description={unread > 0 ? `${unread} unread` : "You are all caught up."}
        actions={
          <Button size="sm" variant="secondary" loading={pending} disabled={unread === 0} onClick={() => void mark()}>
            Mark all as read
          </Button>
        }
      />
      {items.length === 0 ? (
        <EmptyState icon={Bell} title="No notifications yet" body="Likes, comments, mentions and new followers will show up here." />
      ) : (
        <ul className="border-t">
          {items.map((item) => {
            // like/comment/reply reference the clip; follow references the follower, so it opens their profile.
            const href = noticeHref(item);
            const { icon: Icon, className } = icons[item.type];
            const name = item.display_name ?? "Someone";
            return (
              <li key={item.id} className="relative border-b">
                <Link
                  href={href}
                  onClick={() => {
                    if (!item.is_read) void mark(item.id);
                  }}
                  className={cn("flex items-center gap-3 px-4 py-3.5 pr-12 transition-colors hover:bg-hover md:px-5 md:pr-14", !item.is_read && "bg-accent-soft")}
                >
                  <span className="relative shrink-0">
                    <Avatar src={item.avatar_url} name={name} size={44} />
                    <span className={cn("absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-background", className)}>
                      <Icon aria-hidden="true" className="h-3 w-3" fill={item.type === "like" || item.type === "comment_like" ? "currentColor" : "none"} />
                    </span>
                  </span>
                  <span className="min-w-0 text-[15px] leading-5">
                    <span className="font-semibold">{name}</span> {noticeLabel(item)}
                    <span className="block text-xs text-muted">
                      <RelativeTime value={item.created_at} />
                    </span>
                  </span>
                </Link>
                {!item.is_read ? (
                  <button
                    type="button"
                    onClick={() => void mark(item.id)}
                    aria-label={`Mark notification from ${name} as read`}
                    className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full hover:bg-active md:right-3"
                  >
                    <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-accent-text" />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
