"use client";

import { MessageCircle, Pin } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MomentChips } from "@/components/clip/moment-chips";
import type { ClipPatch } from "@/components/clip/edit-clip-dialog";
import { ClipMenu } from "@/components/feed/clip-menu";
import { BookmarkButton } from "@/components/social/bookmark-button";
import { LikeButton } from "@/components/social/like-button";
import { Avatar } from "@/components/ui/avatar";
import { ProfileHoverLink } from "@/components/social/profile-hover-card";
import { RelativeTime } from "@/components/ui/relative-time";
import { ShareButton } from "@/components/ui/share-button";
import { VideoPlayer, type PlayerController } from "@/components/video/video-player";
import { tagLabel } from "@/lib/heroes";
import { useClipComments } from "@/lib/clip-state";
import { getCachedPlayback, warmVideo } from "@/lib/playback-cache";
import { formatCount } from "@/lib/video";
import type { FeedClip } from "@/types/clips";
import { clipPath } from "@/lib/routes";
import { LinkedText } from "@/components/ui/linked-text";
import { hasLinks } from "@/lib/linkify";
import { openComments } from "@/lib/ui-events";
import { seedViewer } from "@/lib/viewer-seed";
import { SeededLink } from "@/components/feed/seeded-link";
import { FeedPhotos } from "@/components/feed/feed-photos";

export function HeroChips({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Heroes">
      {tags.map((tag) => (
        <li key={tag}>
          <Link
            href={`/explore?q=${encodeURIComponent(tagLabel(tag))}`}
            className="inline-flex h-6 items-center rounded-full bg-card px-2.5 text-xs font-medium text-muted transition-colors hover:bg-active hover:text-foreground"
          >
            {tagLabel(tag)}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * One clip in a list (Home, Saved, Explore, profile tabs). Plays inline: it
 * autoplays muted while it is the clip most in view and pauses when it
 * scrolls away. Edits, pinning and saving update the card in place.
 */
export function ClipCard({
  clip,
  active,
  onVisible,
  onHidden,
  onRemoved,
  onSavedChange,
}: {
  clip: FeedClip;
  active: boolean;
  onVisible: (id: string) => void;
  onHidden?: (id: string) => void;
  onRemoved?: (id: string) => void;
  /** Called after the viewer saves or unsaves this clip from the menu or the bookmark button. */
  onSavedChange?: (id: string, saved: boolean) => void;
}) {
  const playerRef = useRef<HTMLDivElement>(null);
  const controller = useRef<PlayerController>(null);
  const router = useRouter();
  const [text, setText] = useState({
    title: clip.title,
    description: clip.description,
    heroTags: clip.heroTags,
    editedAt: clip.editedAt ?? null,
  });
  const [pinned, setPinned] = useState(Boolean(clip.pinnedAt));
  const [saved, setSaved] = useState(Boolean(clip.bookmarked));
  // Comments posted or deleted in the viewer open over this card change this count too.
  const commentsCount = useClipComments(clip.id, clip.commentsCount);

  useEffect(() => {
    const node = playerRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) onVisible(clip.id);
          else if (!entry.isIntersecting || entry.intersectionRatio < 0.25) onHidden?.(clip.id);
        }
      },
      { threshold: [0, 0.25, 0.6] },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [clip.id, onVisible, onHidden]);

  const changeSaved = useCallback(
    (next: boolean) => {
      setSaved(next);
      onSavedChange?.(clip.id, next);
    },
    [clip.id, onSavedChange],
  );

  // Public clips carry their stable video URL, so the player starts without the playback API.
  const videoSource = useMemo(
    () => (clip.videoUrl ? { url: clip.videoUrl, expiresAt: null, poster: clip.thumbnailUrl } : null),
    [clip.videoUrl, clip.thumbnailUrl],
  );

  // The card being watched is the one most likely to be opened: have the viewer route ready before the click.
  useEffect(() => {
    if (active) router.prefetch(clipPath({ id: clip.id, kind: clip.kind }));
  }, [active, clip.id, clip.kind, router]);

  const photo = clip.kind === "photo";
  const openViewer = useCallback(
    (currentTime: number) => {
      const timestamp = Number.isFinite(currentTime)
        ? Math.max(0, currentTime)
        : 0;

      // Start downloading now: the bytes arrive while the viewer page is still rendering on the server.
      const warmUrl = clip.videoUrl ?? getCachedPlayback(clip.id)?.url;
      if (warmUrl) warmVideo(warmUrl);

      seedViewer(clip);
      router.push(clipPath(clip, `?t=${encodeURIComponent(String(timestamp))}`));
    },
    [clip, router],
  );

  const openCommentsModal = useCallback(() => {
    const taken = openComments({ clipId: clip.id, authorName: clip.displayName, kind: clip.kind, count: commentsCount });
    if (taken) return;
    // The modal is not on the page yet (a click before the shell finished loading): the viewer's comments still work.
    seedViewer(clip);
    router.push(clipPath(clip, "#comments"));
  }, [clip, commentsCount, router]);

  const profileHref = `/profile/${clip.username}`;
  const applyEdit = (patch: ClipPatch) => setText(patch);

  return (
    <article aria-labelledby={`clip-${clip.id}-title`} className="border-b px-4 py-4 md:px-5">
      {pinned ? (
        <p className="mb-1.5 ml-[52px] flex items-center gap-1.5 text-xs font-medium text-muted">
          <Pin aria-hidden="true" className="h-3 w-3" /> Pinned
        </p>
      ) : null}
      {/*
        Phone: like Facebook and YouTube. A header (avatar, name, @handle and time on two lines), the text across the full
        width, then the picture edge to edge and the action row.
        From `sm` up: the avatar sits in its own column and everything lines up beside it.
      */}
      <div className="grid grid-cols-[40px_minmax(0,1fr)] gap-x-3">
        <ProfileHoverLink username={clip.username} href={profileHref} aria-label={`${clip.displayName}'s profile`} className="h-10 w-10 rounded-full sm:row-span-2">
          <Avatar src={clip.avatarUrl} name={clip.displayName} size={40} />
        </ProfileHoverLink>

        <div className="flex min-w-0 items-start justify-between gap-2">
          <p className="min-w-0 text-[15px] leading-5 sm:truncate">
            <ProfileHoverLink username={clip.username} href={profileHref} className="block truncate font-semibold hover:underline sm:inline">{clip.displayName}</ProfileHoverLink>
            <span className="block truncate text-[13px] leading-[18px] text-muted sm:inline sm:text-[15px] sm:leading-5">
              {" "}@{clip.username} · <RelativeTime value={clip.createdAt} />
              {text.editedAt ? " · Edited" : ""}
            </span>
          </p>
          <ClipMenu
            clip={{
              id: clip.id,
              userId: clip.userId,
              username: clip.username,
              title: text.title,
              description: text.description,
              heroTags: text.heroTags,
              visibility: clip.visibility,
              editableUntil: clip.editableUntil,
              kind: clip.kind,
            }}
            isOwn={Boolean(clip.isOwn)}
            commentsMode={clip.commentsMode}
            following={Boolean(clip.following)}
            muted={Boolean(clip.muted)}
            restricted={Boolean(clip.restricted)}
            saved={saved}
            pinned={pinned}
            onSavedChange={changeSaved}
            onPinnedChange={setPinned}
            onEdited={applyEdit}
            onDeleted={onRemoved ? () => onRemoved(clip.id) : undefined}
          />
        </div>

        <div className="col-span-2 mt-2.5 min-w-0 sm:col-span-1 sm:col-start-2 sm:mt-0">
          <h2 id={`clip-${clip.id}-title`} className={text.title ? "break-words text-[15px] font-medium leading-6 sm:mt-0.5" : "sr-only"}>
            {/* A first line that holds an address shows it as a link instead; the post still opens from its picture (the comment count opens the comments modal instead). */}
            {hasLinks(text.title) ? <LinkedText text={text.title} /> : <SeededLink href={clipPath(clip)} seed={clip}>{text.title || "Photo post"}</SeededLink>}
          </h2>
          {/* The whole text is shown, never cut off: line breaks are kept and long words or addresses wrap. */}
          {text.description ? <p className="whitespace-pre-wrap break-words text-sm leading-6 text-muted"><LinkedText text={text.description} mentions /></p> : null}
          <HeroChips tags={text.heroTags} />
          {photo ? null : <MomentChips moments={clip.moments} controller={controller} onJump={() => onVisible(clip.id)} />}
        </div>

        {/* On a phone the picture breaks out of the card's side padding and runs to both screen edges. */}
        <div ref={playerRef} className="col-span-2 -mx-4 mt-3 sm:col-span-1 sm:col-start-2 sm:mx-0">
          {photo ? (
            <FeedPhotos clip={clip} title={text.title} />
          ) : (
            <VideoPlayer
              clipId={clip.id}
              title={text.title}
              active={active}
              autoplay
              bleed
              poster={clip.thumbnailUrl}
              source={videoSource}
              controllerRef={controller}
              onPlay={() => onVisible(clip.id)}
              onOpen={openViewer}
            />
          )}
        </div>

        <div className="col-span-2 mt-1.5 flex items-center sm:col-span-1 sm:col-start-2">
          <div className="-ml-2.5 flex items-center">
            <LikeButton
              clipId={clip.id}
              liked={Boolean(clip.liked)}
              count={clip.likesCount}
            />
            {/* Opens the comments on their own (a modal), never the viewer: that is what the picture and the video are for. */}
            <button type="button" onClick={openCommentsModal} aria-haspopup="dialog" className="action-btn">
              <MessageCircle aria-hidden="true" className="h-[18px] w-[18px]" />
              <span className="sr-only">Comments</span>
              <span>{formatCount(commentsCount)}</span>
            </button>
            <ShareButton path={clipPath(clip)} compact />
          </div>
          {photo ? <span className="ml-auto" /> : <span className="ml-auto text-xs tabular-nums text-muted">{formatCount(clip.viewsCount)} views</span>}
          <BookmarkButton clipId={clip.id} saved={saved} onSavedChange={changeSaved} className="-mr-2.5 ml-1" />
        </div>
      </div>
    </article>
  );
}
