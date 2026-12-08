"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useActionState, useEffect, useId, useRef, useState, useTransition } from "react";
import { updatePreferences } from "@/app/(main)/settings/preferences-action";
import { BrowserNotifications } from "@/components/settings/browser-notifications";
import { SettingsSection } from "@/components/settings/settings-section";
import { applyTheme } from "@/components/theme/theme-sync";
import { SelectMenu } from "@/components/ui/select-menu";
import { Switch } from "@/components/ui/switch";
import { languages, translate, type Language } from "@/lib/i18n";
import { mentionPolicyOptions, type MentionPolicy } from "@/lib/mention-policy";
import { setSaveStatus } from "@/lib/save-status";
import { cn } from "@/lib/utils";

type Settings = {
  theme: "light" | "dark" | "system";
  language: Language;
  showHighlights: boolean;
  showPosts: boolean;
  showFollowing: boolean;
  showFollowers: boolean;
  showComments: boolean;
  showLikes: boolean;
  autoplay: boolean;
  defaultMuted: boolean;
  inAppNotifications: boolean;
  notifyLikes: boolean;
  notifyComments: boolean;
  notifyReplies: boolean;
  notifyFollows: boolean;
  mentionPolicy: MentionPolicy;
};

type Flag = Exclude<keyof Settings, "theme" | "language" | "mentionPolicy">;

const initial: { status: string; message?: string } = { status: "idle" };
/** How long after the last change the settings are sent, so a run of toggles is saved once. */
const saveDelay = 500;

/**
 * Appearance, Privacy, Playback and Notifications. There is no Save button: every change is sent to the same server
 * action shortly after it is made, and the header shows "All changes saved" once the server has accepted it.
 */
export function PreferencesForm({ settings }: { settings: Settings }) {
  const [state, action, pending] = useActionState(updatePreferences, initial);
  const [, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const languageId = useId();
  const languageLabelId = useId();
  const [flags, setFlags] = useState<Record<Flag, boolean>>(() => ({
    showHighlights: settings.showHighlights,
    showPosts: settings.showPosts,
    showFollowing: settings.showFollowing,
    showFollowers: settings.showFollowers,
    showComments: settings.showComments,
    showLikes: settings.showLikes,
    autoplay: settings.autoplay,
    defaultMuted: settings.defaultMuted,
    inAppNotifications: settings.inAppNotifications,
    notifyLikes: settings.notifyLikes,
    notifyComments: settings.notifyComments,
    notifyReplies: settings.notifyReplies,
    notifyFollows: settings.notifyFollows,
  }));
  const t = (key: Parameters<typeof translate>[1]) => translate(settings.language, key);
  const themes = [
    { value: "dark", label: t("themeDark"), icon: Moon },
    { value: "light", label: t("themeLight"), icon: Sun },
    { value: "system", label: t("themeSystem"), icon: Monitor },
  ] as const;

  function schedule() {
    setSaveStatus("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const form = formRef.current;
      if (form) startTransition(() => action(new FormData(form)));
    }, saveDelay);
  }

  /** Switch props for one flag: its value comes from state, which the form's change handler keeps in step. */
  const flag = (name: Flag) => ({ name, checked: flags[name] });

  function onFormChange(event: React.ChangeEvent<HTMLFormElement>) {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.type === "checkbox") {
      const name = target.name as Flag;
      setFlags((current) => ({ ...current, [name]: target.checked }));
    }
    schedule();
  }

  // Report the outcome of the last request, unless another change is already waiting to be sent.
  useEffect(() => {
    if (pending || timer.current) return;
    if (state.status === "error") setSaveStatus("error");
    else setSaveStatus("saved");
  }, [pending, state]);

  // Leaving the page within the delay still saves what was changed.
  useEffect(() => {
    const form = formRef.current;
    setSaveStatus("saved");
    return () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      if (form) void updatePreferences(initial, new FormData(form));
    };
  }, []);

  const notificationsOff = !flags.inAppNotifications;
  const visibility = (on: boolean) => (on ? "Public" : "Private");

  return (
    <form ref={formRef} onChange={onFormChange} onSubmit={(event) => event.preventDefault()}>
      <SettingsSection id="appearance" title={t("appearance")} description="Choose how DawnClips looks on this device.">
        <fieldset>
          <legend className="sr-only">{t("appearance")}</legend>
          <div className="grid grid-cols-3 gap-2">
            {themes.map(({ value, label, icon: Icon }) => (
              <label
                key={value}
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-line px-3 py-3 text-sm font-medium transition-colors hover:bg-hover",
                  "has-[:checked]:border-accent-text has-[:checked]:bg-accent-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-text",
                )}
              >
                <input
                  type="radio"
                  name="theme"
                  value={value}
                  defaultChecked={settings.theme === value}
                  onChange={() => {
                    // The theme changes on screen at once; saving it is the form's delayed request, like every other change.
                    applyTheme(value);
                    try {
                      window.localStorage.setItem("dawnclips-theme", value);
                    } catch {
                      // Storage can be blocked; the saved setting still applies on the next load.
                    }
                  }}
                  className="sr-only"
                />
                <Icon aria-hidden="true" className="h-5 w-5" />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="mt-4">
          <label id={languageLabelId} htmlFor={languageId} className="block text-sm font-medium text-foreground">{t("language")}</label>
          <div className="mt-1.5">
            <SelectMenu
              id={languageId}
              labelledBy={languageLabelId}
              name="language"
              defaultValue={settings.language}
              onChange={() => schedule()}
              options={languages.map((language) => ({ value: language.code, label: language.label }))}
            />
          </div>
        </div>
      </SettingsSection>

      <SettingsSection id="privacy" title={t("privacy")} description="Choose what other people can see on your profile, and who can @mention you.">
        <div className="divide-y rounded-xl border px-4">
          <Switch {...flag("showHighlights")} label="Highlights" description="Your published MLBB gameplay clips" trailing={visibility(flags.showHighlights)} />
          <Switch {...flag("showPosts")} label="Photo posts" description="Your screenshots, builds, and match scoreboards" trailing={visibility(flags.showPosts)} />
          <Switch {...flag("showFollowing")} label="Following list" description="Creators and players you follow" trailing={visibility(flags.showFollowing)} />
          <Switch {...flag("showFollowers")} label="Follower list" description="People who follow your profile" trailing={visibility(flags.showFollowers)} />
          <Switch {...flag("showComments")} label="Comments" description="Comments you've written, shown on your profile" trailing={visibility(flags.showComments)} />
          <Switch {...flag("showLikes")} label="Likes" description="Show clips and posts you've liked on your profile" trailing={visibility(flags.showLikes)} />
        </div>
        <fieldset className="mt-6">
          <legend className="text-sm font-medium text-foreground">Allow @mentions from</legend>
          <p className="mt-0.5 text-sm leading-5 text-muted">
            Choose who can @mention you to link your profile in their clips, photo posts, comments and replies. When someone tries to @mention you and your setting doesn&apos;t allow it, they&apos;ll see that you don&apos;t allow @mentions from them.
          </p>
          <div className="mt-3 divide-y rounded-xl border px-4">
            {mentionPolicyOptions.map((option) => (
              <label key={option.value} className="flex cursor-pointer items-start justify-between gap-4 py-3">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">{option.label}</span>
                  <span className="mt-0.5 block text-sm leading-5 text-muted">{option.description}</span>
                </span>
                <span className="relative mt-0.5 inline-flex h-5 w-5 shrink-0">
                  <input
                    type="radio"
                    name="mentionPolicy"
                    value={option.value}
                    defaultChecked={settings.mentionPolicy === option.value}
                    className="peer absolute inset-0 h-full w-full cursor-[inherit] appearance-none rounded-full border-2 border-line-strong transition-colors checked:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text"
                  />
                  <span aria-hidden="true" className="pointer-events-none absolute inset-[5px] rounded-full bg-accent opacity-0 transition-opacity peer-checked:opacity-100" />
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </SettingsSection>

      <SettingsSection id="playback" title={t("playback")} description="How clips behave when you watch them.">
        <div className="divide-y rounded-xl border px-4">
          <Switch {...flag("autoplay")} label="Autoplay visible clips" description="Plays the clip in view. Off when your device prefers reduced motion." />
          <Switch {...flag("defaultMuted")} label="Start muted" />
        </div>
      </SettingsSection>

      <SettingsSection id="notifications" title={t("notifications")} description="Choose what you hear about, in the app and on this device.">
        <div className="space-y-3">
          <BrowserNotifications />
          <div className="divide-y rounded-xl border px-4">
            <Switch {...flag("inAppNotifications")} label="In-app notifications" description="Turn this off to stop all notifications." />
            {/* inert, not disabled: the sub-switches keep their values and still go out with the form. */}
            <div inert={notificationsOff} className={cn("divide-y transition-opacity", notificationsOff && "opacity-50")}>
              <Switch {...flag("notifyLikes")} label="Likes" />
              <Switch {...flag("notifyComments")} label="Comments" />
              <Switch {...flag("notifyReplies")} label="Replies" />
              <Switch {...flag("notifyFollows")} label="New followers" />
            </div>
          </div>
        </div>
      </SettingsSection>
    </form>
  );
}
