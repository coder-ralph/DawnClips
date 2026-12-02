/* DawnClips service worker: shows browser notifications and opens the right page when one is tapped.
 * It caches nothing and never touches fetches, so it cannot change how the app loads or plays video. */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = null;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  if (!data || typeof data.body !== "string") return;
  const url = typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//") ? data.url : "/notifications";
  event.waitUntil(
    self.registration.showNotification(typeof data.title === "string" ? data.title : "DawnClips", {
      body: data.body,
      icon: typeof data.icon === "string" ? data.icon : "/logo-mark.png",
      badge: typeof data.badge === "string" ? data.badge : "/push-badge.png",
      // The same tag replaces a notification that is already showing instead of stacking a second copy.
      tag: typeof data.tag === "string" ? data.tag : undefined,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/notifications", self.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Reuse a DawnClips tab or installed window when one is open, so a tap does not pile up tabs.
      for (const client of windows) {
        if (new URL(client.url).origin === self.location.origin && "navigate" in client) {
          try {
            await client.navigate(target.href);
            return client.focus();
          } catch {
            /* fall through to opening a new window */
          }
        }
      }
      return self.clients.openWindow(target.href);
    })(),
  );
});
