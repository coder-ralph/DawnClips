# DawnClips

Community platform for Mobile Legends: Bang Bang gameplay highlights.

DawnClips is an unofficial community project and is not endorsed by or affiliated with Moonton or Mobile Legends: Bang Bang.

DawnClips includes authentication, uploads, the feed, social actions, explore, settings, moderation, and account deletion.

## Stack

- Next.js 16 App Router, TypeScript, Tailwind CSS 4
- Clerk for Google OAuth and passwordless email
- Supabase PostgreSQL with Row Level Security
- Cloudflare R2 in a later phase

## Prerequisites

- Node.js 20.9 or newer
- A Clerk application
- A Supabase project
- The Clerk Supabase integration activated (required before profiles can be saved)

## Setup

```bash
npm install
cp .env.example .env.local
```

Fill in `.env.local`. Do not commit it.

### Clerk

Development keys can be created with:

```bash
npx clerk init
```

Then, in the Clerk Dashboard:

1. Set the application name to DawnClips.
2. Enable Google as a social connection.
3. Enable email verification code (passwordless). Do not enable passwords.
4. Activate the [Supabase integration](https://dashboard.clerk.com/setup/supabase) and copy the Clerk domain.
5. Add `http://localhost:3000` to the allowed redirect origins.

### Supabase

1. Create a project.
2. Open Authentication → Sign In / Providers → Add provider → Clerk, and paste the Clerk domain.
3. Copy the project URL and the publishable/anon key into `.env.local`.
4. Copy the service-role key into `SUPABASE_SERVICE_ROLE_KEY`. Never expose it to the browser.
5. Run `schema.sql` in the SQL editor. If an older schema is already applied, run the `schema-phaseN.sql` files after the one you last applied, in order (the newest is `schema-phase29.sql`).

The SQL editor runs as the table owner and bypasses RLS. It does not prove the policies. Test as the Authenticated role.

### Cloudflare R2

1. Create a bucket and an API token with object read and write.
2. Put the account id, keys, and bucket name in `.env.local`.
3. Add a CORS rule that allows `PUT` and `GET` from your site origin, with `AllowedHeaders` including `Content-Type`. A wildcard origin works for a local test and should not be the production setting.
4. Keep the bucket private. `R2_PUBLIC_URL` is optional and is used only for published public clips. Private and unlisted playback uses a short-lived signed URL and is never stored.

Uploads go from the browser straight to R2. The app verifies the object size, content type, and MP4 `ftyp` signature before publishing.

### Webhooks

Create a Clerk webhook endpoint at `/api/webhooks/clerk` for `user.created`, `user.updated`, and `user.deleted`. Put the signing secret in `CLERK_WEBHOOK_SIGNING_SECRET`.

Webhook delivery is eventually consistent. The app also creates a profile on the first authenticated request, so sign-in does not wait for the webhook. `user.deleted` only marks the profile pending deletion. It does not remove clips or R2 objects; that cleanup is a later phase, and deleting the profile first would lose the object keys.

### Browser notifications (Web Push)

People can turn on notifications for this browser or device in Settings → Notifications. The browser's permission prompt appears only when they press **Enable**, never on page load.

1. Generate a key pair once: `npx web-push generate-vapid-keys`.
2. Set `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (public key) and `VAPID_PRIVATE_KEY` (private key, server only). `VAPID_SUBJECT` is optional (a `mailto:` or `https:` contact; it defaults to the site URL).
3. Run `schema-phase18.sql`. It adds the `push_subscriptions` table (server only: no browser access), the delivery claim used to avoid duplicates, and the "liked your comment" notification type.

Without the keys the switch shows "not available yet" and nothing is sent. Keep the private key out of the repository.

What it sends: a new follower ("started following you! Follow them back now!"), a like on a clip or post, a comment on a clip or post, a reply to a comment, and a like on a comment. Tapping one opens the profile, clip, post or comment section. It follows the same switches as in-app notifications: a type that is switched off, blocked or restricted people, and your own actions never notify.

How delivery works: the notification row is created by the database as before. After the request that caused it, the server claims recent unread rows once (`claim_push_notifications`, which locks rows so two requests cannot both send the same one) and sends them with the `web-push` library. Each message carries the notification id as its topic, so a repeat replaces the earlier one. A subscription that the push service reports as gone (404 or 410) is removed.

Limits to know about:

- Support is the browser's: current Chrome, Edge and Firefox on desktop and Android, and Safari on macOS. On iPhone and iPad (iOS 16.4 or later) it works only after Share → Add to Home Screen and opening DawnClips from the home screen; the app manifest makes that possible. Settings explains this when it detects iOS in a normal tab.
- If permission is blocked in the browser, Settings says so; it can only be changed in the browser's site settings.
- A notification is sent only when the action went through this server. A message sent while the device is offline is held by the push service for up to an hour, then dropped; the in-app notification is still there.
- Opening a push does not mark the notification as read, and the badge on the app icon is not synced.
- The small icon in the Android status bar (`badge`) is `public/push-badge.png`: a 96×96 white silhouette of the logo on a truly transparent background, scaled to fill the width (about 5% margin) so it is as big as other apps' badges. Android draws only its shape, so a coloured logo would show as a solid blob. The large colour logo (`icon`) is still `public/logo-mark.png`.
- The service worker (`public/sw.js`) only shows notifications and handles taps. It caches nothing and does not touch requests or video.
- The delivery path has been tested against a real Postgres schema and in unit tests, but a real push to a real phone needs your keys and a device; test that after deploying.

### Notifications page

`/notifications` groups the list by when things happened (Today, Last 7 days, Last 30 days, Earlier, in the viewer's own time zone; a heading shows only when it has rows). Each row has the person's avatar with a small badge for the kind of activity, the text with a short time (`9h`, `2d`, `4w`; hover or tap for the full date), a one-line piece of the comment where there is one, and the post's picture on the right. A new follower gets a **Follow back** / **Following** button instead of a picture, and comment rows get a **Reply** shortcut to the thread.

The extras come from `lib/notification-details.ts`, with no new SQL. It reads the posts, comments and follows with the signed-in person's own token (row-level security applies, so a hidden comment or a private post simply has no snippet or picture); only a photo post's cover is read with the server client, and only for posts that person's own query returned. The page and `GET /api/notifications` share it, so a live refresh keeps the pictures. `comment` and `reply` notifications do not store the comment, so their snippet is the person's newest matching comment on that post at or before the notification (display only; no match means no snippet).

### Real-time comments and notifications

Open pages stay in step across devices. A new comment (or reply, edit, like) appears for everyone reading the clip, and reading a notification or pressing **Mark all as read** on one device updates the badge and the list on the others, with no refresh.

How it works: the page listens with Supabase Realtime ("Postgres changes", one shared socket per tab, using the same Clerk session token as the rest of the app). The change itself is never used: it only tells the page to load the data again through the same API as before (`list_comments`, `list_notifications`, and `GET /api/notifications/unread` for the badge), so blocks, restrictions, signed image addresses and row-level security behave as they always did. A new comment gets a yellow line that goes away 8 seconds after it has been on screen.

1. Run `schema-phase19.sql`. It only adds `comments` and `notifications` to the `supabase_realtime` publication (safe to run again; it changes no data and does nothing if Realtime is not enabled).
2. Realtime must be on for the project, and Clerk must be set up as a third-party auth provider (already needed for row-level security).

Without step 1 (or if the socket cannot connect) nothing breaks: each open page checks again every 15 seconds. While the socket is connected the check is a slow safety net (every 60 seconds), because Supabase does not promise that every message is delivered and deletions are not pushed (Realtime does not apply row-level security to deletes). A tab in the background does not refresh, and closes its socket after a minute; it catches up when it comes back to the front. Signed-out visitors do not listen.

Limits to know about:

- Each open, visible tab holds one Realtime connection, which counts against the connection limit of the Supabase plan.
- A deletion by someone else disappears from an open page within a minute (the safety net), not instantly.
- Timestamps update themselves: a comment reads "just now" for its first minute, then "1m ago", "2m ago".
- Tested with mocks and a browser harness; a real Supabase Realtime connection with real Clerk tokens needs to be tried after deploying.

### Post text, @mentions and photo order

**New clip**, **New photo post** and **Edit** share one form: a **Title** (the headline, up to 90 characters, with its own counter, a clear divider underneath) and a **Description** (up to 500, with its own counter and an **@ Mention** button). The two limits used to share one 500-character budget; they are separate now. A post saved under the old limits keeps its longer title (up to 120) or description exactly as it is; an edit just cannot make a field longer or replace it with another over-long text.

Typing `@` in a description or a comment (or pressing the **@** button) lists people: with nothing typed it is the people you follow; once you type, anyone whose username or name starts with it, people you follow first. Choosing one writes `@username` into the text. Mentions are stored as that plain text plus a `content_mentions` row per (post or comment, person), and pages link only `@usernames` that belong to a real, visible account. A username change makes older `@oldname` text stop linking (it stays readable).

Each person mentioned gets one notification, "*Name* mentioned you in a post" or "*Name* mentioned you in a comment", no matter how many times they are named or how often the text is edited. Nothing is sent for mentioning yourself, deleted accounts, people who blocked you or restricted you, private posts, or more than 10 people in one text. The notification follows the same in-app and push settings as the others (there is no separate Mentions switch yet). Notifications for a post go out right after it is published, in the same way as the storage check.

Photo posts: drag a photo to reorder (mouse, or touch and hold a moment, then drag; Shift plus an arrow key on the keyboard). Click a photo, or open its preview and press **Set as cover**, to make it the cover, which is the first photo and is marked with a ring and a "Cover" badge. No schema change is involved for the cover.

1. Run `supabase/schema-phase21.sql` in the SQL editor **before** deploying this version (the new code calls its functions). It is additive and safe to run again: one table (`content_mentions`, server only), the two new notification types, the mention functions, and new versions of `add_comment`, `add_comment_with_media`, `edit_comment`, `edit_clip` and the notification list, count and push-claim functions.

### Zooming photos in the post viewer

The post viewer (`PhotoCarousel` with `variant="fill"`) zooms the photo that is showing; feed cards do not. On a computer (`md` and wider) two floating buttons sit in the bottom right corner of the photo, **Zoom in** and **Zoom out** (disabled at the limits; each press is 1.5x, up to 5x, and zooming out lands exactly on 1x). The same keys work: **+**, **-** and **0** (reset). Drag a zoomed photo with the mouse to move it, double click to zoom to 2.5x on the spot and again to go back; a trackpad pinch (or ctrl + wheel) zooms, and the wheel moves a zoomed photo. On a touch screen the buttons are hidden (`hidden md:flex`) so nothing covers the photo: pinch with two fingers, double tap to zoom in and out, drag with one finger once zoomed. The photo can be moved until its edge meets the edge of the frame, never further. Moving to another photo (arrows, keys, swipe) starts it unzoomed.

`touch-action` is dynamic, not fixed: while the photo is not zoomed it is `pan-x pan-y` (the carousel's own swipe between photos still works, and the pinch comes to the viewer instead of zooming the whole page); once zoomed it is `none`, so a one-finger drag moves the photo instead of the carousel. The math is in `lib/image-zoom.ts` (pure, tested), the gestures and buttons in `components/post/zoom-pane.tsx`. The photo stage is black in both themes, so the buttons use the same dark discs as the viewer's close button.

### Tags keep the capitalization you type

A tag is saved and shown exactly as typed: `MLBBMemories`, `MANIAC`, `fanart` and `LateNightGrind` stay as they are, and `DawnClipsUpdate` is not split into "Dawnclips Update". Tags can be one word or several words (letters, numbers, spaces and hyphens, 1 to 40 characters, up to 5 per post). Nothing is added, removed or re-cased on the way in.

Only capitalization is ignored when tags are compared, so `FanArt` and `fanart` are one tag: a post cannot carry both, related clips, tag counts, trending tags and the Explore filter treat them as one, and the tag lists show the spelling used most often. `Dawn Clips`, `Dawn-Clips` and `DawnClips` are different tags. Characters outside the allowed set (punctuation, `#`, `_`, emoji, accents) become a word break. Hero tags are still stored by hero id and shown by the hero's name, so typing a hero's name picks the hero.

1. Run `supabase/schema-phase22.sql` in the SQL editor **before** deploying this version (the new code relies on its `hero_tag_keys` column and functions). It is additive and safe to run again: a lowercase match column and index for tags, and new versions of `related_clips`, `trending_sidebar`, `explore_search`, `search_explore` and `edit_clip`. The first run also rewrites tags saved by the old code once (their original capitalization was never stored, so `dawnclips-update` becomes `Dawnclips Update`); retype the tag in **Edit** to get the exact spelling you want. Later runs never touch tags again.

### Profile Comments tab

The Comments tab on a profile lists the person's comments as quiet rows: a 16:9 thumbnail of the post or clip (the same `ClipThumb` as the feed grid and More clips: the poster, else the video's own first frame; a poster that will not load falls back too), "Commented on ...", a Clip or Post badge, the time, the comment, its likes and replies, and "Jump to thread →" (on hover, or always on a touch screen). Filter pills show how many comments there are in All comments, On Clips and On Posts, and the "Group by time" switch (on by default) puts them under headings worked out from the viewer's own calendar days: **Today**; **This week** (1 to 7 days ago); **This month** (earlier this month, more than 7 days ago); a month and year such as **November 2026** (earlier months of this year); and a year such as **2025**. Clicking a row opens a "Thread context" preview with the post or clip and the comment, and "Open full thread →" goes to the comments of that post or clip as before.

1. Run `supabase/schema-phase23.sql` in the SQL editor **before** deploying this version. It only replaces the `profile_activity` function (the Comments tab part), so it is additive and safe to run again; no table or row changes. Who can see which comment is unchanged. The tab now loads the newest 100 comments (before, it loaded all of them).

### Comments modal (feed cards)

On a feed card (Home, Explore, Saved and the profile tabs) the **Comment** button opens only the conversation, in a modal; the video or photos on the card, and the title, still open the clip or photo viewer. The two never trigger each other. `components/social/comments-modal.tsx` is mounted once in the app shell and opened by an event (`openComments` in `lib/ui-events.ts`); it reuses `CommentSection` with `layout="modal"` (the list fills the space and the box for a new comment is pinned under it) and takes the same `/api/clips/[id]/comments` data as the viewer. It focuses the comment box as it opens and pauses the videos behind it. A wide screen gets a centred dialog; a phone gets a sheet from the bottom that lifts above the on-screen keyboard (`lib/keyboard-inset.ts`). Signed-out visitors can read the comments and see a log-in prompt in place of the box. A click before the shell has mounted the modal falls back to the viewer's comments (`/clip/[id]#comments`). Notifications and the profile Comments tab still open the viewer at `#comments`. On iOS Safari the keyboard may need one more tap on the box, because it only opens for a focus that happens directly inside a tap. The modal is mounted once in the app shell, which stays mounted across navigations, so it watches the route itself: it closes when the pathname changes (a name, avatar or `@mention` in the conversation, the bottom navigation, Back/Forward) and as soon as a link inside it is followed (`lib/modal-links.ts`; Ctrl/Cmd-click, new-tab, download and `#anchor` links leave it open). Closing unmounts the panel, so any reply, edit, draft and keyboard offset are dropped.

### Likes and comment counts stay in sync

A feed card and the clip viewer opened over it show the same heart and counts. The page behind a viewer is kept mounted (Cache Components hides it instead of unmounting it), so the card used to keep the numbers it loaded with. `lib/clip-state.ts` is a small per-tab store: the like button, the comment section and the viewer write what they learn (a click, the server's answer, a fresh load) and the cards, the viewer's count and the viewer's opening placeholder read it. A clip nobody touched has no entry, so cards still follow their own data; a list loaded from the server refreshes any entry it contains; nothing is stored beyond the tab.

### Link-preview (Open Graph) cards for clips and posts

`/clip/[id]` and `/post/[id]` share one 1200×630 card (`lib/og/clip-card.tsx`, rendered by `opengraph-image.tsx`). The picture runs edge to edge across the whole image (no margin, frame or bars; a portrait poster is cropped to fill), under a dark scrim and purple corner accents that keep the text readable on any clip: the logo is top-left, the title (bold Geist, `lib/og/fonts/`, SIL OFL) sits at the left, and the creator's avatar, display name and `@username` are bottom-left, with no tags or other labels. A clip also gets a centred play button with a gradient ring and its real `views_count` with an eye icon in a dark pill bottom-right; a post has no play button or view count, and shows a `1/N` badge top-right when it has several photos. The title, creator and counts all come from the clip's data; the site address and the duration are not drawn. Private, unlisted and missing clips still get the plain `public/og.png`, so nothing about them leaks.

The bucket is private and post photos are WebP, which the card renderer cannot draw. `lib/og/thumbnail.ts` therefore downloads the picture (only from `R2_PUBLIC_URL`'s host or the account's R2 endpoint, which is where signed URLs point, with no redirects and a size cap), crops it to the frame and re-encodes it as JPEG with `sharp`. If the poster cannot be read at its public URL, the card falls back to a signed URL for the clip's own poster; if nothing can be read, the frame stays the purple placeholder. Chat apps and social networks cache the card for a while; re-share the link or use the platform's debugger to refresh it.

### Discord inline video player

Discord plays a video inside the chat only when the page's `og:video` points straight at a `.mp4`/`.webm`/`.mov` file and `og:image` is set (its [link-preview docs](https://docs.discord.com/developers/link-previews/overview): the page is read once within about 10 seconds, previews are cached for about 30 minutes). So for **Discord's crawler only** (`Discordbot` in the user agent, `lib/embed-video.ts`), `clipMetadata` adds `og:type video.other`, `og:video` + `og:video:secure_url` + `og:video:type video/mp4` + a 1280×720 size, and a `twitter:card player`; every other platform (Facebook, Messenger, Threads, X, ...) gets exactly the ordinary card above, with no video tags. Two public endpoints back it, both answering signed-out visitors only (never the caller's session, so their responses are safe to cache):

- `/clip/[id]/video.mp4` is the stable `og:video` address. It checks that the clip is published, public and a video, then 302-redirects to the file in R2 (the public URL, or a freshly signed one, valid for `CLIP_PLAYBACK_URL_TTL_SECONDS`). The address never expires, which matters because Discord and its media proxy keep it and fetch it again later; the signed URL behind it does. Nothing is streamed through the server. The response is cached for 60 seconds, so a clip made private or deleted stops being served within about a minute.
- `/clip/[id]/poster.jpg` is the `og:image` for Discord: the clip's own poster cropped to 16:9, with no text on it (Discord draws its own title and play button). Without a readable poster it redirects to `/og.png`.

Private, unlisted and photo posts get neither the video tags nor a 200 from these endpoints (404). Limits: Discord decides how large the player is drawn and whether the file plays (H.264 in an MP4, as uploads are, is safest; very large files may be skipped); a clip that is later made private can still play from Discord's own cached copy until that expires; use a new `?v=2` on the link to refresh a stale preview. Whether Discord follows the redirect on the video URL is not stated in its documentation, so check a real share after deploying (see the PR notes).

### Players to follow and Discover players

Below **Popular creators** (and above the disclaimer) the right rail of Home and Explore has **Players to follow**: up to four people with avatar, name and @handle (both link to the profile), a small label (**New to DawnClips**, **Follows you**, **Followed by <name>** or **Suggested for you**) and a Follow button that flips to **Following** at once and is rolled back with a message if the request fails. **See all** (top right of the section) opens **Discover players** at `/explore/players`: the same list, up to 30 people, in the same rows. Both pages use the same rail component and the same database function, so the rail shows the first four of that list.

Hovering a name or avatar in **Popular creators**, **Players to follow** and **Discover players** opens the same profile hover card as on clips (mouse only; touch and keyboard just follow the link). The Follow button sits next to the link, not inside it, and shares its state with the hover card and every other follow button.

"Popular creators" only counts clips from the last 7 days, so before this a new account with nothing published could only be found by search, a mention or a direct link; players to follow include accounts with no posts.

1. Run `supabase/schema-phase24.sql` in the SQL editor **before** deploying this version (the rail and the page call its `suggest_profiles` function). It is additive and safe to run again: one read-only function, no table or row changes. **If you ran an earlier copy of this file, run it again**: it raises the function's limit from 8 to 30, which Discover players needs (with the old copy the page would stop at 8 people). Until it is run the rail section is left out and the rest of the rail works as before; the page shows "Could not load players".

The function leaves out the signed-in person, everyone they already follow, deleted and being-deleted accounts, anyone blocked in either direction, and anyone they muted or restricted; it only returns what a public profile already shows (name, username, avatar). Order: people who follow you, then people followed by people you follow, then accounts that joined in the last 14 days, then accounts with something public; ties rotate daily, so the list is stable for a day. The candidate pool is bounded (the 100 newest accounts, up to 100 of your followers and up to 200 people your follows follow), so the cost does not grow with the number of accounts. Signed-out visitors see no rail section, and `/explore/players` asks them to log in (Follow needs an account). The page is `noindex`.

### Posting comments, and timed comments ("@ 0:05")

Sending a comment (the send button, or Enter on a computer; Shift + Enter is a new line, and on a phone Enter stays a new line) empties the box at once and puts the comment in the list as "Posting…", with the count already up. When the server answers, the saved comment replaces it. If it does not go through, the comment stays on screen as "Failed to post" with **Retry** (nothing is retyped, the photo and timestamp are kept) and **Discard**. Pressing **Reply** fills the box with the author's `@name ` so you can start typing; it is ordinary text (you can delete it), separate from the @mention picker. Sending only that name does nothing.

A comment on a video can carry an optional time: press **Add timestamp** under the box to tie it to the second the video is at (turn it off again with the same button). It shows as an amber `@ 0:05` badge, and pressing the badge jumps the video to that second. Comments without a time, and every comment posted before this, show no badge.

1. Run `supabase/schema-phase25.sql` in the SQL editor **before** deploying this version. It is safe to run again: it adds one nullable column (`comments.clip_seconds`, empty for every existing comment) and two new functions, `add_comment_at` and `add_comment_with_media_at` (they call the existing `add_comment` / `add_comment_with_media`, which are not changed), and replaces `list_comments` with the same function plus that field. Until it is run, comments without a timestamp keep working, but a timed comment cannot be posted and the list does not carry the time.
2. Then run `supabase/schema-phase26.sql` (also safe to run again, no table changes). It replaces `record_mentions` so that **a person gets one notification per comment**: someone named in a reply (for example the `@name` the Reply button fills in) gets only "mentioned you in a comment", not also "replied to your comment" or "commented on your post". Take the `@name` out of the reply and the normal reply notification is sent; name other people and each of them gets the mention while the author of the comment you answer still gets the reply, unless they are named too. A name added later by editing is not announced to someone already told about that comment. Until it is run, a prefilled reply notifies the author twice, as before.

### Who can @mention you (Settings → Privacy)

**Allow @mentions from** has three choices: **Everyone** (the default, and what every existing account keeps), **People you follow** (only people *you* follow can @mention you) and **No one**. It applies to comments, replies, clip descriptions and photo posts. The rule lives in the database, so it holds for the website, the API and direct calls alike: a comment, an edited comment or an edited description that newly names someone who does not allow it is refused as a whole and nothing is saved, counted or sent. The person is told who ("@ana doesn't allow @mentions from you"); a comment keeps its text, photo and time, with **Edit** putting it back in the box. The @mention picker still lists such people, greyed out with "Doesn't allow @mentions", but cannot choose them. A name already recorded on a comment or post stays allowed when it is edited, blocked people are skipped without a message (the setting never reveals a block), and a post's description is checked when the upload starts (the publish step also never notifies or records someone who does not allow it).

3. Run `supabase/schema-phase27.sql` in the SQL editor **before** deploying this version (after phases 25 and 26). It is safe to run again: one column with a default (`profile_settings.mention_policy`, `everyone`), three small functions and replacements of `record_mentions` and `mention_suggestions`. Until it is run, the setting cannot be saved to anything but Everyone (other settings still save) and nobody is restricted.

### View counting, watch sessions and block privacy

A view is one legitimate playback session, for signed-in people and signed-out visitors alike (no account is ever needed). Before, every request added a view (and a watch row), signed out with no limit at all, so a script could inflate a clip's count, which feeds Trending and creator Insights. Now:

- **When it is reported** (`lib/view-session.ts`, used by the viewer, feed and profile cards, full screen and the mini player): after the video has really played for 3 seconds (a clip shorter than that: when most of it has played), once per play session. A loop, a pause and resume, a seek, the feed card turning into the viewer, a remount or a refresh is the same session. A session ends when the video ends, scrolls out of the active spot or the page is hidden, so a replay or coming back later is a new one. The mini player starts "covered" for the clip it carries on from the viewer, and reports the next clip it moves on to once that has really played. The browser also skips a repeat report of the same clip within a minute.
- **What the database counts** (`record_view_session`, service role only): a viewer, meaning a signed-in person (by account, whatever the device) or a signed-out visitor, can add another view to the same clip only after **one clip length since the last counted view (at least 1 minute, at most 5)**. Replays and returning later count, and so do the creator's own. There is no once-a-day rule. Repeats inside the cooldown are answered with a read and no write.
- **Caps stop automation**, generous because an address is often shared: views 300 per viewer per hour, 1500 per address per hour, 300 per address per clip per hour (shared mobile and Wi-Fi addresses stay under it; a script rotating user agents on one address cannot pile onto one clip) and 3000 per clip per hour (a circuit breaker); watch sessions 30 per viewer per clip per hour, 600 per viewer, 1200 per address and 3000 per clip per hour. Anything over a cap is ignored without an error, and a refused visit does not start the cooldown. The numbers are in `supabase/schema-phase28.sql`. Counters are one atomic statement, so concurrent requests cannot beat a cap.
- **Privacy**: a signed-out visitor is a keyed hash (HMAC-SHA256 under `VISITOR_HASH_SECRET`) of the address and user agent, and the address alone gives the per-address key (an IPv6 address counts as its /64). Raw addresses and user agents are never stored or logged. The IP comes from Vercel's `x-vercel-forwarded-for` (Vercel overwrites it; `x-real-ip` and `x-forwarded-for` are fallbacks).
- **Kept separate**: the public view count (`clips.views_count`), unique signed-in viewers (`clip_views`, still one row per person), watch sessions and watch time (`clip_watch_events`, `/watch`). Insights and Trending read the same columns as before.
- **Known limit**: two people on the same address with the same browser and user agent (two identical phones on one Wi-Fi) are one signed-out visitor, so their views of the same clip inside the cooldown count once. Signed-in people are always separate.
- **Block privacy**: `users_are_blocked(a, b)` let anyone ask whether any two profile ids have a block between them. It is no longer callable by signed-out or signed-in clients; the row-level-security policies use `is_blocked_with(other)`, which reads who is asking from the verified token and answers only about that person's own relationships. `profile_relationship` now reports `blocked` only when the caller made the block, so a person who was blocked learns nothing from it (the profile stays "not found" for them, as before).

Setup:

1. Run `supabase/schema-phase28.sql` in the SQL editor **before** deploying this version (after phase 27). It is safe to run again. It adds one small partial index, replaces `record_clip_view`, `record_clip_watch` and `profile_relationship` (same signatures; the first two keep working for the previous app version while you deploy), adds the functions above, recreates six policies with the same rules and revokes `users_are_blocked` from `anon` and `authenticated`.
2. Set `VISITOR_HASH_SECRET` in Vercel for **Production** (and in `.env.local` if you want it locally): at least 32 random characters, for example `openssl rand -hex 32`. Keep it stable. In production a missing or shorter value means signed-out views and watch time are **not counted** (a random secret per serverless instance would give every instance its own idea of who a visitor is); signed-in counting still works, only without the per-address caps. Local development and Vercel previews fall back to a random per-process secret. Changing the secret only changes visitor identities, so cooldowns restart.
3. Optional, in the Vercel dashboard (Firewall): one rate-limit rule on `POST` to the view and watch endpoints, in **Log** mode first. See the handoff for the exact settings. It runs before the function and costs no invocation when it blocks; counters are per region, so treat it as a coarse brake.

### Database rate limits and notification de-duplication

Every limit used to live in a Next route, but anyone with a Clerk token can call the same Postgres functions (or write the same tables) through Supabase directly. Phase 29 moves the ceiling into the database, so it holds however the request arrives:

- **Social actions are limited by triggers** (`social_rate_guard`) on `likes`, `comment_likes`, `follows`, `bookmarks`, `profile_controls`, `blocks`, `reports`, `comments` (new comments and text edits) and `clips` (title, description, tags, visibility, comment mode, pin). Each action has a burst limit and a longer one (`social_rate_rule`), counted per person with the single-statement `claim_rate_slot`, so parallel requests cannot beat them. A like and an unlike both count. Over a limit the action fails with `rate limited` (SQLSTATE `PT429`); `lib/social.ts` answers 429, as do the block and comment-setting routes. Only the signed-in person's own rows count: the key is the row's owner and must equal `requesting_profile_id()` (the verified token), so the service role, account deletion and rows other people own are never limited. The numbers are above what the routes allow, which keep their own separate counters.
- **`consume_rate_limit` takes only listed actions.** `route_rate_rule` lists the actions the routes use and their numbers; the `max_hits` and `window_seconds` a caller passes are ignored and any other action returns `false` without writing a row. **When you add a rate-limited route, add its action to `route_rate_rule` in a new phase** (`tests/rate-limits-db.test.ts` reads the calls in `app/` and fails when one is missing or the numbers differ).
- **`notify_user` does not repeat itself.** The same like, follow or comment like (same recipient, kind and reference) is not notified again within 24 hours, so like / unlike / like tells the owner once. Comments, replies and mentions are never merged. One person can create at most 60 notifications an hour for one recipient and 300 an hour in all; past that the action still works and only the notification (and push) is skipped.
- **Clean-up.** `purge_rate_limits` deletes up to 200 rows whose window started more than two days ago, on about 1% of limited calls (no rule has a window longer than a day, so those rows are expired). The migration also runs that delete once for rows that piled up earlier. There is no `pg_cron` job, and `clip_watch_events` is not pruned.

Setup: run `supabase/schema-phase29.sql` in the SQL editor **before** deploying this version (after phase 28). It is safe to run again. Before running it you can count what the clean-up will remove: `select count(*), count(*) filter (where window_start < now() - interval '2 days') from public.rate_limits;`.

### Settings

Settings has eight sections: Public profile, Sign-in & security, Blocked, restricted & muted, Appearance, Privacy, Playback and Notifications, plus Delete account. Preferences save automatically a moment after each change; the header shows "All changes saved". Settings and Sign out are in the **More** menu, not in the main navigation.

Sign-in & security is built in DawnClips on top of Clerk's user and session APIs: change email (a 6-digit code is sent to the new address, which becomes primary only after it is verified), connect or disconnect Google (never the last way to sign in), see where you are signed in, and sign out one device or all of them. Clerk may ask for a fresh sign-in confirmation before a sensitive change. This needs email verification code enabled in the Clerk dashboard (see above).

### Admin dashboard (owner only)

`/admin` is a private Overview page for the owner: total users, published clips, photo posts, comments, R2 storage use, a status pill and recent activity. It reads the existing Supabase and R2 setup and has no admin API routes. The Overview needs no migration; the Settings page (below) needs `supabase/schema-phase20.sql`.

Setup: set `ADMIN_USER_ID` (server-only, required) to your Clerk user ID (Clerk dashboard → Users → your user, `user_...`). Optionally set `R2_FREE_ALLOWANCE_GB` (default `10`). Restart or redeploy after changing either. `SUPABASE_SERVICE_ROLE_KEY` and the four `R2_*` variables are used as before; the R2 token must be allowed to list objects.

Who can open it: only the one Clerk user whose ID equals `ADMIN_USER_ID`. If the variable is missing, empty or not shaped like a Clerk user ID (a list or `*` is not understood), nobody can open it. Signed-out visitors are redirected to sign in; any other signed-in account gets the ordinary "not found" page (HTTP 404). The check is made separately in `proxy.ts` (real redirect and 404 status), in the admin layout, in every page section, in every data function and in the refresh Server Action, and the service-role client is only created after it passes. `/admin` is `noindex` and disallowed in `robots.txt`.

How the numbers are made:

- Users: profiles that are not fully deleted. Clips: published videos (any visibility). Photo posts: published photo posts. Comments: comments that are not deleted. Each is its own count query, run together; one that fails shows "Could not load" on its own card, never 0.
- R2 storage: the whole bucket is listed (`ListObjectsV2`, 1000 objects per request) and summed, with a split by first path segment (clips, posts, comment-images, other). The result is cached for one hour (listing is a Class A operation) and the owner can press Refresh (once a minute). If the listing stops at its limit (500 requests or 25 seconds) the size and the object count are both shown as partial ("Partial result", "≥"), never as exact totals.
- The percentage and remaining space compare the current size with the allowance in decimal GB (an assumption; Cloudflare does not state the unit). Cloudflare bills the average of each day's peak over the month (GB-month), which the S3 API cannot report, so that row says "Unavailable" and the percentage is labelled an estimate. Showing the real GB-month would need Cloudflare's GraphQL Analytics API and an API token, which is not set up.
- Status pill: "All monitored services operational" covers only what is checked (the database counts and the R2 listing), not the whole application.

#### Settings: storage limit, alerts and upload pause

Open the avatar menu → **Settings** (`/admin/settings`). Run `supabase/schema-phase20.sql` once first (one server-only table, `admin_settings`; until then the Overview works as before and Settings shows a notice and cannot save).

- **Storage usage limit**: your own limit (MB or GB). Empty uses the default, which is `R2_FREE_ALLOWANCE_GB` (10 GB). So the variable stays in Vercel as the default, and a limit set here (for example 5 GB) wins over it. The Overview then shows the usage against your limit and names the free allowance beside it.
- **When storage limit is reached**: *Send alert only*, or *Send alert and block new uploads*. Blocking refuses new videos, photo posts and comment images (`503`, "Uploads are paused for now") when the storage is at the limit or the upload would take it past the limit. Uploads that already started can finish, and nothing is deleted. Profile pictures live in Clerk, not R2, and are not affected. The check is made on the server in the three upload-start routes, so it cannot be bypassed from the browser.
- **Send alert → Web browser notification**: a Web Push to the browsers where you turned it on ("Send test" checks it). It needs the VAPID keys above and uses the same browser permission and subscription as your DawnClips notifications.
- **Storage warning**: an earlier level that sends a reminder before the limit (must be lower than the limit).

How it works: every part reads one stored measurement of the bucket (totals only), which is refreshed when it is older than 2 minutes (30 seconds when usage is within 10% of the limit; older buckets are measured less often, up to once an hour, because each 1000 objects is one Class A operation), when an upload is published, and when you press Refresh. Each alert is sent once per crossing and sent again only after usage has dropped below the level and crossed it again. An alert that reached no browser is retried at the next measurement. If the settings cannot be read, uploads are allowed (the pause fails open). Measurements run only while something uses them (the pause or alerts is on), plus when you open the Overview.

Limits: the dashboard has been tested with mocks and a browser harness (fake Clerk, Supabase and R2), not against real services; recent activity covers new users, published videos and published photo posts only; adding a page to `config/admin.ts` shows the navigation automatically.

### Local development

```bash
npm run dev
```

Open http://localhost:3000.

## Scripts

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

CI (`.github/workflows/ci.yml`) runs the same four on pull requests to `main` and on pushes to `main`. `@electric-sql/pglite` is a devDependency (installed by `npm ci`) that the database tests need; `tests/pglite-installed.test.ts` fails if it is missing.

## Architecture notes that later phases must keep

- Clerk `sub` is the only trusted identity. Do not accept a user id from the client.
- Policies use `auth.jwt()->>'sub'`. `auth.uid()` is null for Clerk third-party tokens.
- Public profile reads go through `get_public_profile()`. A table select returns only the signed-in user's row, because row policies cannot hide email and game ids.
- Unlisted clips are not readable through a table select. Playback uses `authorize_clip_playback`, which only the service role can call.
- Engagement counters cannot be updated by a normal client update.
- The service-role client must not also forward the user's access token.
- Link preview cards in comments are made by the server (`/api/link-preview`, `/api/link-preview/image`). Both need a signed-in user and are rate limited. `lib/link-preview.ts` only contacts public addresses (checked at connection time, redirects included), ports 80/443, with size and time caps. Pictures are re-served from DawnClips so a linked site never sees who viewed it. Do not call another site's address from the browser or relax these checks.
- "Hide comment" is a per-account choice kept in the browser (`lib/hidden-comments.ts`), not in the database: it never changes what anyone else sees and does not follow the person to another device.

## Not in this phase

Account deletion removes R2 objects before database rows and does not report success if cleanup fails.
