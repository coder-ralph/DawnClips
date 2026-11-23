"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  classifyPushSupport,
  currentPushSubscription,
  disablePush,
  enablePush,
  readPushEnvironment,
  type PushSupport,
} from "@/lib/push-client";

type View =
  | { state: "loading" }
  | { state: "unsupported" }
  | { state: "needs-install" }
  | { state: "not-configured" }
  | { state: "ready"; publicKey: string; on: boolean; blocked: boolean };

const base = "Get an alert on this device for new followers, likes, comments and replies. It follows the notification switches below.";

export function BrowserNotifications() {
  const [view, setView] = useState<View>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const support: PushSupport = classifyPushSupport(readPushEnvironment());
    if (support !== "supported") {
      setView({ state: support === "needs-install" ? "needs-install" : "unsupported" });
      return;
    }
    try {
      const response = await fetch("/api/push", { cache: "no-store" });
      const body = (await response.json().catch(() => ({}))) as { configured?: boolean; publicKey?: string | null; enabled?: boolean };
      if (!response.ok || !body.configured || !body.publicKey) {
        setView({ state: "not-configured" });
        return;
      }
      const subscription = await currentPushSubscription();
      const blocked = Notification.permission === "denied";
      // On means this browser is subscribed, permission is still granted and the server knows about it.
      setView({ state: "ready", publicKey: body.publicKey, blocked, on: Boolean(subscription) && !blocked && Boolean(body.enabled) });
    } catch {
      setView({ state: "not-configured" });
    }
  }, []);

  useEffect(() => {
    // Reads browser state (service worker, permission) that only exists on the client, so it cannot run during render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function change(next: boolean) {
    if (view.state !== "ready" || busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (next) {
        const result = await enablePush(view.publicKey);
        if (!result.ok) setMessage(result.message);
      } else {
        const result = await disablePush();
        if (!result.ok) setMessage("Could not turn off browser notifications. Try again.");
      }
    } finally {
      await load();
      setBusy(false);
    }
  }

  const card = (description: React.ReactNode, status?: { on: boolean }, action?: React.ReactNode) => (
    <div className="flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Push notifications
          {status ? (
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${status.on ? "border border-success/30 bg-success/10 text-success" : "bg-hover text-muted"}`}>
              {status.on ? "Enabled" : "Not enabled"}
            </span>
          ) : null}
        </p>
        <p className="mt-1 text-[13px] leading-5 text-muted">{description}</p>
      </div>
      {action}
    </div>
  );

  if (view.state === "loading") return card("Checking this browser…", undefined, <Button variant="secondary" size="sm" disabled className="self-start sm:self-center">Enable</Button>);
  if (view.state === "unsupported") return card("This browser does not support them. Try Chrome, Edge, Firefox or Safari.");
  if (view.state === "needs-install") {
    return card("On iPhone and iPad (iOS 16.4 or later), tap Share, then Add to Home Screen, open DawnClips from your home screen and turn this on there.");
  }
  if (view.state === "not-configured") return card("Not available yet: the server has no push keys configured.");
  return card(
    <>
      {view.blocked ? "Blocked for this site. Allow notifications in your browser's site settings to turn this on." : base}
      {message ? <span role="alert" className="mt-1 block text-danger">{message}</span> : null}
    </>,
    { on: view.on },
    <Button
      variant="secondary"
      size="sm"
      className="self-start sm:self-center"
      loading={busy}
      disabled={view.blocked}
      aria-pressed={view.on}
      onClick={() => void change(!view.on)}
    >
      {view.on ? "Turn off" : "Enable"}
    </Button>,
  );
}
