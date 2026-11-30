import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("the shared post text fields: Title with 0/90, a divider, Description with @ Mention and 0/500", () => {
  const source = strip(read("components/upload/post-text-fields.tsx"));
  assert.match(source, /titlePlaceholder = "What's your highlight\?"/);
  assert.match(source, /<CharCounter length=\{titleLength\} max=\{titleMax\}/);
  assert.match(source, /<CharCounter length=\{descriptionLength\} max=\{descriptionMax\}/);
  assert.match(source, /border-t border-line-strong/, "a divider under the title");
  assert.match(source, /<AtSign[\s\S]*?Mention/, "the @ Mention button");
  assert.match(source, /onClick=\{picker\.insertStarter\}/);
  assert.match(source, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/, "the button keeps the caret in the text box");
  assert.match(source, /<MentionSuggestions picker=\{picker\}/);
  assert.match(source, /event\.key === "Enter"[\s\S]*?textarea\.current\?\.focus\(\)/, "Enter in the title moves on instead of posting");
  assert.match(source, /<label htmlFor=\{`\$\{idPrefix\}-title`\} className="sr-only">Title/);
  assert.match(source, /<label htmlFor=\{`\$\{idPrefix\}-description`\} className="sr-only">Description/);
});

test("New clip, New photo post and Edit use the shared fields; the title is required only for a clip", () => {
  const clip = strip(read("components/upload/upload-modal.tsx"));
  assert.match(clip, /<PostTextFields/);
  assert.match(clip, /canPost = Boolean\(file\) && cleanTitle\.length > 0 && !overLimit && !busy/);
  assert.match(clip, /title: cleanTitle,\s*description: description\.trim\(\)/);
  assert.match(clip, /Add a title to post/);
  const photo = strip(read("components/upload/photo-composer.tsx"));
  assert.match(photo, /<PostTextFields/);
  assert.match(photo, /title: title\.trim\(\),\s*description: description\.trim\(\)/);
  assert.doesNotMatch(photo, /caption/);
  assert.match(photo, /canPost = items\.length > 0 && !working && configured && !overLimit/, "a photo post needs no title");
  const edit = strip(read("components/clip/edit-clip-dialog.tsx"));
  assert.match(edit, /<PostTextFields/);
  assert.match(edit, /title: cleanTitle,\s*description: cleanDescription/);
});

test("the mention picker: typing @ opens the list, the button inserts @, arrows and Enter choose, Escape closes only the list", () => {
  const hook = strip(read("components/social/use-mention-picker.ts"));
  assert.match(hook, /findMentionTrigger\(/);
  assert.match(hook, /insertMentionStarter\(/);
  assert.match(hook, /applyMention\(/);
  assert.match(hook, /\/api\/mentions\/suggest\?q=/);
  assert.match(hook, /AbortController/);
  assert.match(hook, /"ArrowDown"/);
  assert.match(hook, /"ArrowUp"/);
  assert.match(hook, /"Enter"/);
  assert.match(hook, /"Tab"/);
  assert.match(hook, /"Escape"[\s\S]*?preventDefault\(\);[\s\S]*?stopPropagation\(\)/, "Escape does not close the modal behind it");
  assert.match(hook, /role: "combobox"/);
  assert.match(hook, /"aria-activedescendant"/);
  const list = strip(read("components/social/mention-suggestions.tsx"));
  assert.match(list, /"Following"/);
  assert.match(list, /"All users"/);
  assert.match(list, /role="listbox"/);
  assert.match(list, /role="option"/);
  assert.match(list, /You are not following anyone yet/);
  assert.match(list, /No one found\./);
  assert.match(list, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/, "choosing a person keeps focus in the text box");
});

test("the suggestion list is a solid, layered surface with clear rows and states in both themes", () => {
  const list = strip(read("components/social/mention-suggestions.tsx"));
  assert.match(list, /z-50 [^"]*border-popover-line bg-popover shadow-popover/, "opaque popover surface above everything else");
  assert.doesNotMatch(list, /bg-background-secondary/, "that name is not a Tailwind colour, so it painted nothing");
  assert.match(list, /border-b border-popover-line[^"]*text-muted/, "muted heading with a divider underneath");
  assert.match(list, /size=\{40\}/);
  assert.match(list, /font-bold[\s\S]*?@\{person\.username\}/, "name above the handle");
  assert.match(list, /hover:bg-popover-hover/);
  assert.match(list, /bg-accent-soft shadow-\[inset_3px_0_0_var\(--accent\)\]/, "the keyboard row looks different from the hovered row");
  const css = read("app/globals.css");
  const dark = css.slice(css.indexOf(':root,\n[data-theme="dark"]'), css.indexOf('[data-theme="light"] {'));
  const light = css.slice(css.indexOf('[data-theme="light"] {'), css.indexOf("@theme inline"));
  assert.match(dark, /--popover: #18181b;/, "zinc-900");
  assert.match(dark, /--popover-hover: rgb\(39 39 42 \/ 0\.8\);/, "zinc-800/80");
  assert.match(light, /--popover: #ffffff;/);
  assert.match(light, /--popover-hover: #f4f4f5;/, "zinc-100");
  assert.match(css, /--color-popover: var\(--popover\);/);
  assert.match(css, /--shadow-popover: var\(--popover-shadow\);/);
});

test("the comment box has an @ button between the photo and emoji buttons, and the same picker", () => {
  const source = strip(read("components/social/comment-composer.tsx"));
  assert.match(source, /useMentionPicker\(\{ value, onChange, textareaRef: textarea/);
  assert.match(source, /<MentionSuggestions picker=\{picker\} placement="above" \/>/);
  assert.match(source, /\{\.\.\.picker\.textareaProps\}/);
  assert.match(source, /if \(picker\.onKeyDown\(event\)\) return;/, "the list gets Enter before the comment is sent");
  assert.match(source, /aria-label="Mention someone"/);
  assert.match(source, /onClick=\{picker\.insertStarter\}/);
  const photo = source.indexOf('aria-label="Add photo"');
  const mention = source.indexOf('aria-label="Mention someone"');
  assert.ok(photo > 0 && mention > photo, "the @ button follows the photo button");
});

test("mentions are linked in descriptions and comments (and only when the account exists), never in titles", () => {
  const linked = strip(read("components/ui/linked-text.tsx"));
  assert.match(linked, /mentions\?: boolean/);
  assert.match(linked, /splitMentions\(/);
  assert.match(linked, /<MentionLink /);
  const link = strip(read("components/social/mention-link.tsx"));
  assert.match(link, /\/profile\/\$\{/);
  assert.match(link, /useResolvedMention\(/);
  for (const file of ["components/feed/clip-card.tsx", "components/clip/clip-viewer.tsx", "components/social/comment-section.tsx"]) {
    assert.match(strip(read(file)), /<LinkedText[^>]*\bmentions\b/, file);
  }
  const resolver = strip(read("lib/mention-resolve.ts"));
  assert.match(resolver, /\/api\/mentions\/resolve\?\$\{/);
  assert.match(resolver, /u=\$\{encodeURIComponent\(handle\)\}/);
});

test("mention routes: signed-in only for suggestions, rate limited, validated handles for resolving, never cached publicly", () => {
  const suggest = strip(read("app/api/mentions/suggest/route.ts"));
  assert.match(suggest, /Unauthorized[\s\S]*?401/);
  assert.match(suggest, /consume_rate_limit/);
  assert.match(suggest, /callSocial<Suggestions>\("mention_suggestions"/);
  assert.match(suggest, /Cache-Control": "private, no-store"/);
  const resolve = strip(read("app/api/mentions/resolve/route.ts"));
  assert.match(resolve, /callSocial[^(]*\("resolve_mentions"/);
  assert.match(resolve, /Cache-Control": "private, max-age=60"/);
});

test("a published post tells the people it mentions after the response, and edits and comments do it in the database", () => {
  for (const file of ["app/api/clips/upload/complete/route.ts", "app/api/posts/upload/complete/route.ts"]) {
    assert.match(strip(read(file)), /after\(\(\) => announcePostMentions\(published\.data\.id\)\)/, file);
  }
  const notify = strip(read("lib/mention-notify.ts"));
  assert.match(notify, /rpc\("record_mentions", \{ kind: "clip"/);
  assert.match(notify, /deliverPendingPush\(\)/);
  const social = strip(read("lib/social.ts"));
  assert.match(social, /"edit_comment"/);
  assert.match(social, /"edit_clip"/);
  const sql = read("supabase/schema-phase21.sql");
  assert.match(sql, /grant execute on function public\.record_mentions\(text, uuid\) to service_role/, "only the server can record mentions");
  assert.doesNotMatch(sql, /grant execute on function public\.record_mentions[^;]*authenticated/);
});

test("notifications: 'mentioned you in a post' and 'mentioned you in a comment', with the @ icon, opening the right place", () => {
  const list = strip(read("components/notifications/notification-list.tsx"));
  assert.match(list, /mention_post: "mentioned you in a post"/);
  assert.match(list, /mention_comment: "mentioned you in a comment"/);
  assert.match(list, /AtSign/);
  assert.match(list, /mention_post/);
});

test("the photo grid: drag and drop to reorder, click to set the cover, a clear cover badge, no arrow buttons", () => {
  const grid = strip(read("components/upload/photo-grid.tsx"));
  assert.match(grid, /onPointerDown=\{\(event\) => begin\(event, photo\.key\)\}/);
  assert.match(grid, /TOUCH_HOLD_MS/, "touch: press and hold, so scrolling the page still works");
  assert.match(grid, /addEventListener\("touchmove", onTouchMove, \{ passive: false \}\)/);
  assert.match(grid, /requestAnimationFrame\(tick\)/, "auto-scroll while dragging");
  assert.match(grid, /prefers-reduced-motion/);
  assert.match(grid, /onClick=\{\(\) => \{\s*if \(suppressClick\.current\) return;\s*setCover\(photo\.key\)/, "a click sets the cover, a drop does not");
  assert.match(grid, /moveToFront\(keys, from\)/);
  assert.match(grid, /ring-2 ring-accent-text/);
  assert.match(grid, /> Cover\s*<\/span>/);
  assert.match(grid, /Set as cover/);
  assert.match(grid, /event\.shiftKey/, "keyboard: Shift plus an arrow key");
  assert.match(grid, /aria-live="polite"/);
  assert.doesNotMatch(grid, /ArrowLeft aria|<ArrowLeft|<ArrowRight/);
  const composer = strip(read("components/upload/photo-composer.tsx"));
  assert.doesNotMatch(composer, /ArrowLeft|ArrowRight|function move\(/, "the < > buttons are gone");
  assert.match(composer, /Drag and drop to reorder\. Click a photo to make it the cover\./);
  assert.match(composer, /<PhotoPreviewDialog/);
});

test("the photo preview: previous, next, set as cover and remove, in a dialog that Escape closes on its own", () => {
  const preview = strip(read("components/upload/photo-preview-dialog.tsx"));
  assert.match(preview, /aria-label="Previous photo"/);
  assert.match(preview, /aria-label="Next photo"/);
  assert.match(preview, /"Set as cover"/);
  assert.match(preview, /"Cover photo"/);
  assert.match(preview, /aria-label="Remove this photo"/);
  assert.match(preview, /showModal\(\)/);
  assert.match(preview, /onCancel=\{\(event\) => \{\s*event\.preventDefault\(\);\s*onClose\(\);/);
});

test("phase 21 is additive: no drops of tables or columns", () => {
  const sql = read("supabase/schema-phase21.sql");
  assert.doesNotMatch(sql, /drop table|drop column|truncate|delete from public\./i);
  assert.deepEqual([...sql.matchAll(/\bdrop (\w+)/gi)].map((match) => match[1]), ["constraint"], "only the type check is replaced");
  assert.match(sql, /create table if not exists public\.content_mentions/);
  assert.match(sql, /alter table public\.content_mentions enable row level security/);
  assert.match(sql, /revoke all on public\.content_mentions from anon, authenticated/i);
});
