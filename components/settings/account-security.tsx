"use client";

import { useClerk, useReverification, useSession, useUser } from "@clerk/nextjs";
import { Check, Monitor, Smartphone } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import {
  canDisconnectAccount,
  clerkErrorMessage,
  deviceLabel,
  isCancelledByPerson,
  isCompleteCode,
  isValidEmail,
  lastActiveLabel,
  locationLabel,
  normalizeCode,
  normalizeEmail,
  providerName,
  sessionCountLabel,
  sortSessions,
} from "@/lib/account-security";

type ActiveSession = Awaited<ReturnType<NonNullable<ReturnType<typeof useUser>["user"]>["getSessions"]>>[number];
type EmailResource = NonNullable<ReturnType<typeof useUser>["user"]>["emailAddresses"][number];
type ExternalAccount = NonNullable<ReturnType<typeof useUser>["user"]>["externalAccounts"][number];

const subheading = "mb-2 text-xs font-medium uppercase tracking-wider text-muted";
const card = "rounded-xl border";

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4">
      <path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.56-5.17 3.56-8.81z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.94H1.28v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.29 14.3a7.2 7.2 0 0 1 0-4.6v-3.1H1.28a12 12 0 0 0 0 10.8l4.01-3.1z" />
      <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.6 4.58 1.79l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4.01 3.1C6.23 6.87 8.88 4.76 12 4.76z" />
    </svg>
  );
}

/**
 * Sign-in & security, built in DawnClips instead of Clerk's hosted account screen. Clerk stays the backend: every
 * action here is a Clerk call on the signed-in user (email addresses, connected accounts, sessions). The calls that
 * Clerk treats as sensitive are wrapped in useReverification, so if the sign-in is not recent enough Clerk asks the
 * person to confirm it once and then the action carries on.
 */
export function AccountSecurity() {
  const { isLoaded, user } = useUser();
  const { session } = useSession();
  const { signOut } = useClerk();
  const toast = useToast();

  const [sessions, setSessions] = useState<ActiveSession[] | null>(null);
  const [sessionsError, setSessionsError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState<ExternalAccount | null>(null);
  const [signOutAllOpen, setSignOutAllOpen] = useState(false);
  const [accountPending, setAccountPending] = useState(false);
  const [accountError, setAccountError] = useState("");

  const destroyAccount = useReverification((account: ExternalAccount) => account.destroy());
  const connectGoogle = useReverification(() =>
    user!.createExternalAccount({ strategy: "oauth_google", redirectUrl: window.location.href }),
  );

  const loadSessions = useCallback(async () => {
    if (!user) return;
    try {
      setSessions(await user.getSessions());
      setSessionsError(false);
    } catch {
      setSessionsError(true);
    }
  }, [user]);

  useEffect(() => {
    // Sessions come from Clerk's API, so they can only be read once the user object is there.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadSessions();
  }, [loadSessions]);

  if (!isLoaded) {
    return <div className="space-y-3" role="status" aria-label="Loading sign-in and security"><div className="skeleton h-20 rounded-xl" /><div className="skeleton h-20 rounded-xl" /><div className="skeleton h-32 rounded-xl" /></div>;
  }
  if (!user) return <p className="text-sm text-muted">Sign in to manage your account.</p>;

  const primary = user.primaryEmailAddress;
  const verified = primary?.verification?.status === "verified";
  const hasVerifiedEmail = user.emailAddresses.some((email) => email.verification?.status === "verified");
  const accounts = user.externalAccounts;
  const hasGoogle = accounts.some((account) => account.provider === "google");
  const ordered = sessions ? sortSessions(sessions, session?.id) : [];

  async function disconnect() {
    if (!disconnecting) return;
    setAccountPending(true);
    setAccountError("");
    try {
      await destroyAccount(disconnecting);
      await user?.reload();
      toast(`${providerName(disconnecting.provider)} disconnected`);
      setDisconnecting(null);
    } catch (error) {
      if (!isCancelledByPerson(error)) setAccountError(clerkErrorMessage(error, "Could not disconnect that account."));
    } finally {
      setAccountPending(false);
    }
  }

  async function connect() {
    setAccountError("");
    try {
      const created = await connectGoogle();
      const target = created?.verification?.externalVerificationRedirectURL;
      if (target) window.location.href = target.toString();
    } catch (error) {
      if (!isCancelledByPerson(error)) setAccountError(clerkErrorMessage(error, "Could not connect Google."));
    }
  }

  async function revoke(target: ActiveSession) {
    setBusyId(target.id);
    try {
      await target.revoke();
      toast("Signed out of that device");
      await loadSessions();
    } catch (error) {
      toast(clerkErrorMessage(error, "Could not sign out that device."), "error");
    } finally {
      setBusyId(null);
    }
  }

  async function signOutEverywhere() {
    setBusyId("all");
    try {
      // Other devices first, then this one: ending this session last keeps the page working until then.
      await Promise.all((sessions ?? []).filter((item) => item.id !== session?.id).map((item) => item.revoke()));
      await signOut({ redirectUrl: "/" });
    } catch (error) {
      toast(clerkErrorMessage(error, "Could not sign out every device."), "error");
      setBusyId(null);
      setSignOutAllOpen(false);
      await loadSessions();
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className={subheading}>Email address</h3>
        <div className={`${card} flex flex-col justify-between gap-3 px-4 py-3.5 sm:flex-row sm:items-center`}>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{primary?.emailAddress ?? "No email on this account"}</span>
              {primary ? (
                verified ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success">
                    <Check aria-hidden="true" className="h-3 w-3" /> Verified
                  </span>
                ) : (
                  <span className="rounded-full border border-danger/30 bg-danger-soft px-2 py-0.5 text-[11px] font-medium text-danger">Not verified</span>
                )
              ) : null}
            </div>
            <p className="mt-1 text-[13px] text-muted">Used for 6-digit verification codes and account alerts.</p>
          </div>
          <Button variant="secondary" size="sm" className="self-start sm:self-center" onClick={() => setEmailOpen(true)}>Change email</Button>
        </div>
      </div>

      <div>
        <h3 className={subheading}>Connected accounts</h3>
        {accounts.length > 0 ? (
          <ul className={`${card} divide-y`}>
            {accounts.map((account) => (
              <li key={account.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-hover text-sm font-semibold">
                    {account.provider.includes("google") ? <GoogleMark /> : providerName(account.provider).charAt(0)}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm">
                      <span className="font-medium">{providerName(account.provider)}</span>
                      {account.emailAddress ? <span className="text-muted"> · {account.emailAddress}</span> : null}
                    </p>
                    <p className="text-[13px] text-muted">
                      {account.provider.includes("google") ? "One-tap Google Sign-In enabled" : "Sign-in enabled"}
                    </p>
                  </div>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canDisconnectAccount({ connectedCount: accounts.length, hasVerifiedEmail })}
                  title={canDisconnectAccount({ connectedCount: accounts.length, hasVerifiedEmail }) ? undefined : "Verify an email address first, so you keep a way to sign in."}
                  onClick={() => {
                    setAccountError("");
                    setDisconnecting(account);
                  }}
                >
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <div className={`${card} flex items-center justify-between gap-3 px-4 py-3.5`}>
            <p className="text-sm text-muted">No connected accounts.</p>
          </div>
        )}
        {!hasGoogle ? (
          <Button variant="secondary" size="sm" className="mt-3" onClick={() => void connect()}>Connect Google</Button>
        ) : null}
        {accountError && !disconnecting ? <p className="mt-2 text-sm text-danger" role="alert">{accountError}</p> : null}
      </div>

      <div>
        <div className="mb-2 flex items-baseline justify-between gap-3">
          <h3 className="text-xs font-medium uppercase tracking-wider text-muted">Session security</h3>
          {sessions ? <span className="text-xs text-muted">{sessionCountLabel(sessions.length)}</span> : null}
        </div>
        <div className={card}>
          {sessions === null && !sessionsError ? (
            <div className="space-y-3 p-4" role="status" aria-label="Loading sessions"><div className="skeleton h-12 rounded-lg" /><div className="skeleton h-12 rounded-lg" /></div>
          ) : null}
          {sessionsError ? (
            <p className="px-4 py-4 text-sm text-muted">
              Could not load your sessions. <button type="button" onClick={() => void loadSessions()} className="font-medium text-accent-text underline-offset-2 hover:underline">Try again</button>
            </p>
          ) : null}
          {ordered.length > 0 ? (
            <ul className="divide-y">
              {ordered.map((item) => {
                const current = item.id === session?.id;
                const Icon = item.latestActivity?.isMobile ? Smartphone : Monitor;
                return (
                  <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                    <div className="flex min-w-0 items-center gap-3">
                      <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border bg-hover text-muted"><Icon className="h-4 w-4" /></span>
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          {deviceLabel(item.latestActivity)}
                          {current ? <span className="rounded bg-hover px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">This device</span> : null}
                        </p>
                        <p className="truncate text-[13px] text-muted">
                          {locationLabel(item.latestActivity)}
                          {item.latestActivity?.ipAddress ? <> · <span className="font-mono text-xs">{item.latestActivity.ipAddress}</span></> : null}
                        </p>
                        {lastActiveLabel(item.lastActiveAt, current) ? (
                          <p className={`text-[13px] ${current ? "text-success" : "text-muted"}`}>{lastActiveLabel(item.lastActiveAt, current)}</p>
                        ) : null}
                      </div>
                    </div>
                    {!current ? (
                      <Button variant="ghost" size="sm" className="text-danger hover:bg-danger-soft" loading={busyId === item.id} onClick={() => void revoke(item)}>Sign out</Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div className="flex flex-col gap-3 border-t px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[13px] text-muted">Sign out every browser and device currently signed in to your DawnClips account.</p>
            <Button variant="danger" size="sm" className="self-start sm:self-center" onClick={() => setSignOutAllOpen(true)}>Sign out all devices</Button>
          </div>
        </div>
      </div>

      <ChangeEmailDialog open={emailOpen} onClose={() => setEmailOpen(false)} />

      <Dialog
        open={disconnecting !== null}
        onClose={() => setDisconnecting(null)}
        title={`Disconnect ${disconnecting ? providerName(disconnecting.provider) : "account"}?`}
        description="You will no longer be able to sign in to DawnClips with it. Your clips, posts and profile are not affected."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDisconnecting(null)}>Cancel</Button>
            <Button variant="dangerSolid" loading={accountPending} onClick={() => void disconnect()}>Disconnect</Button>
          </>
        }
      >
        {accountError ? <p className="text-sm text-danger" role="alert">{accountError}</p> : null}
      </Dialog>

      <Dialog
        open={signOutAllOpen}
        onClose={() => setSignOutAllOpen(false)}
        title="Sign out all devices?"
        description="This ends every active DawnClips session on every browser and device, including this one."
        footer={
          <>
            <Button variant="ghost" onClick={() => setSignOutAllOpen(false)}>Cancel</Button>
            <Button variant="dangerSolid" loading={busyId === "all"} onClick={() => void signOutEverywhere()}>Sign out all</Button>
          </>
        }
      />
    </div>
  );
}

/** Two steps: the new address, then the 6-digit code sent to it. The old address is removed only after the new one is confirmed. */
function ChangeEmailDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = useUser();
  const toast = useToast();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [resent, setResent] = useState(false);
  const created = useRef<EmailResource | null>(null);

  const createEmail = useReverification((address: string) => user!.createEmailAddress({ email: address }));
  const makePrimary = useReverification((id: string) => user!.update({ primaryEmailAddressId: id }));
  const removeEmail = useReverification((address: EmailResource) => address.destroy());

  const discardUnverified = useCallback(async () => {
    const stale = created.current;
    created.current = null;
    // An address that was added but never confirmed would otherwise sit on the account; removing it is best effort.
    if (stale && stale.verification?.status !== "verified") await stale.destroy().catch(() => undefined);
  }, []);

  const close = useCallback(() => {
    void discardUnverified();
    setStep("email");
    setEmail("");
    setCode("");
    setError("");
    setResent(false);
    onClose();
  }, [discardUnverified, onClose]);

  async function sendCode(event?: React.FormEvent) {
    event?.preventDefault();
    if (!user) return;
    const address = normalizeEmail(email);
    if (!isValidEmail(address)) {
      setError("Enter a valid email address.");
      return;
    }
    if (address === user.primaryEmailAddress?.emailAddress?.toLowerCase()) {
      setError("That is already your email address.");
      return;
    }
    setPending(true);
    setError("");
    try {
      // Reuse an address that was added a moment ago and is still waiting for its code (a resend).
      const existing = created.current?.emailAddress === address ? created.current : null;
      const resource = existing ?? (await createEmail(address));
      created.current = resource;
      await resource.prepareVerification({ strategy: "email_code" });
      setStep("code");
      setCode("");
    } catch (caught) {
      if (!isCancelledByPerson(caught)) setError(clerkErrorMessage(caught, "Could not send a code to that address."));
    } finally {
      setPending(false);
    }
  }

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    const resource = created.current;
    if (!user || !resource) return;
    if (!isCompleteCode(code)) {
      setError("Enter the 6-digit code.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const result = await resource.attemptVerification({ code });
      if (result.verification?.status !== "verified") {
        setError("That code is not right. Check it and try again.");
        return;
      }
      const previous = user.primaryEmailAddress;
      await makePrimary(resource.id);
      let removedOld = true;
      if (previous && previous.id !== resource.id) {
        try {
          await removeEmail(previous);
        } catch {
          removedOld = false;
        }
      }
      await user.reload();
      created.current = null;
      toast(removedOld ? "Email address updated" : "Email updated. Your old address is still on the account.");
      close();
    } catch (caught) {
      if (!isCancelledByPerson(caught)) setError(clerkErrorMessage(caught, "Could not verify that code."));
    } finally {
      setPending(false);
    }
  }

  async function resend() {
    const resource = created.current;
    if (!resource) return;
    setPending(true);
    setError("");
    try {
      await resource.prepareVerification({ strategy: "email_code" });
      setResent(true);
    } catch (caught) {
      setError(clerkErrorMessage(caught, "Could not send a new code."));
    } finally {
      setPending(false);
    }
  }

  async function back() {
    await discardUnverified();
    setStep("email");
    setCode("");
    setError("");
    setResent(false);
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Change email address"
      description={step === "email" ? "Enter your new email address. We will send a 6-digit code to confirm it is yours." : `Enter the 6-digit code we sent to ${normalizeEmail(email)}.`}
    >
      {step === "email" ? (
        <form noValidate onSubmit={(event) => void sendCode(event)} className="space-y-4">
          <div>
            <label htmlFor="new-email" className="block text-sm font-medium">New email address</label>
            <input id="new-email" type="email" autoComplete="email" inputMode="email" value={email} onChange={(event) => setEmail(event.target.value)} className={`${inputClass} mt-1.5`} placeholder="you@example.com" />
          </div>
          {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" loading={pending} disabled={email.trim() === ""}>Send code</Button>
          </div>
        </form>
      ) : (
        <form onSubmit={(event) => void verify(event)} className="space-y-4">
          <div>
            <label htmlFor="email-code" className="block text-sm font-medium">Verification code</label>
            <input
              id="email-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={code}
              onChange={(event) => setCode(normalizeCode(event.target.value))}
              className={`${inputClass} mt-1.5 text-center font-mono text-lg tracking-[0.4em]`}
              placeholder="000000"
            />
          </div>
          {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
          {resent && !error ? <p className="text-sm text-success" role="status">A new code is on its way.</p> : null}
          <div className="flex items-center justify-between gap-2">
            <button type="button" onClick={() => void resend()} disabled={pending} className="text-sm font-medium text-accent-text hover:underline disabled:opacity-50">Send a new code</button>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => void back()}>Back</Button>
              <Button type="submit" loading={pending} disabled={!isCompleteCode(code)}>Verify &amp; update</Button>
            </div>
          </div>
        </form>
      )}
    </Dialog>
  );
}
