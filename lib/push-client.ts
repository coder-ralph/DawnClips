/**
 * Browser side of Web Push: what this browser can do, and turning notifications on and off for it. Nothing here runs
 * until the person flips the switch in Settings; the permission prompt is never shown on page load.
 */
export type PushEnvironment = {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  isIOS: boolean;
  isStandalone: boolean;
};

export type PushSupport = "supported" | "needs-install" | "unsupported";

/**
 * iPhone and iPad only deliver web push to a site added to the home screen (iOS 16.4 or later); in an ordinary Safari tab
 * the Push API is simply missing, so that case is told apart from a browser that cannot do it at all.
 */
export function classifyPushSupport(env: PushEnvironment): PushSupport {
  if (env.hasServiceWorker && env.hasPushManager && env.hasNotification) return "supported";
  if (env.isIOS && !env.isStandalone) return "needs-install";
  return "unsupported";
}

export function readPushEnvironment(): PushEnvironment {
  const ua = navigator.userAgent;
  const iPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return {
    hasServiceWorker: "serviceWorker" in navigator,
    hasPushManager: "PushManager" in window,
    hasNotification: "Notification" in window,
    isIOS: /iPad|iPhone|iPod/.test(ua) || iPadOS,
    isStandalone:
      window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true,
  };
}

/** The VAPID public key arrives URL-safe base64; pushManager.subscribe wants the raw bytes. */
export function urlBase64ToBytes(value: string) {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

async function registration() {
  const existing = await navigator.serviceWorker.getRegistration("/");
  // register() on an existing registration just checks for a newer worker, so calling it again is cheap and safe.
  const registered = existing ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }));
  await navigator.serviceWorker.ready;
  return registered;
}

export async function currentPushSubscription() {
  const existing = await navigator.serviceWorker.getRegistration("/");
  return existing ? existing.pushManager.getSubscription() : null;
}

export type EnableResult = { ok: true } | { ok: false; reason: "denied" | "dismissed" | "failed"; message: string };

/** Asks permission (only now, because the person asked), subscribes this browser and tells the server. */
export async function enablePush(publicKey: string): Promise<EnableResult> {
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission === "denied") {
    return { ok: false, reason: "denied", message: "Notifications are blocked for this site. Allow them in your browser's site settings, then try again." };
  }
  if (permission !== "granted") {
    return { ok: false, reason: "dismissed", message: "Permission was not given, so notifications stay off." };
  }
  try {
    const reg = await registration();
    const subscription =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey) as BufferSource }));
    const response = await fetch("/api/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(subscription.toJSON()),
    });
    if (!response.ok) {
      // The server did not keep it, so do not leave a subscription behind that nothing will ever use.
      await subscription.unsubscribe().catch(() => false);
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return { ok: false, reason: "failed", message: body.error ?? "Could not turn on browser notifications." };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "failed", message: "This browser could not set up notifications. Try again, or use another browser." };
  }
}

export async function disablePush(): Promise<{ ok: boolean }> {
  try {
    const subscription = await currentPushSubscription();
    if (!subscription) return { ok: true };
    const endpoint = subscription.endpoint;
    const response = await fetch("/api/push", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
    if (!response.ok) return { ok: false };
    await subscription.unsubscribe();
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
