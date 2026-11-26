"use client";

import { Bell, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { saveStorageSettings, sendTestStorageAlert } from "@/app/admin/settings/actions";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/field";
import { SelectMenu } from "@/components/ui/select-menu";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { classifyPushSupport, enablePush, readPushEnvironment } from "@/lib/push-client";
import type { LimitAction, SizeUnit } from "@/lib/admin/storage-settings";
import { cn } from "@/lib/utils";

export type FormValues = {
  /** Empty = use the default. */
  limitValue: string;
  limitUnit: SizeUnit;
  action: LimitAction;
  alertBrowser: boolean;
  warningEnabled: boolean;
  warningValue: string;
  warningUnit: SizeUnit;
};

type Props = {
  initial: FormValues;
  /** "10 GB", for the placeholder and the hints. */
  defaultLimit: string;
  /** False until the settings table exists: the form is shown but cannot save. */
  available: boolean;
  channel: { pushConfigured: boolean; publicKey: string | null; devices: number };
};

const units = [{ value: "MB", label: "MB" }, { value: "GB", label: "GB" }] as const;
type Field = "limit" | "action" | "warning" | "alert";

function Card({ id, title, description, children }: { id: string; title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-4">
      <h2 id={id} className="text-[15px] font-semibold">{title}</h2>
      {description ? <p className="mt-1 text-sm leading-5 text-muted">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function SizeInput({ id, value, unit, placeholder, disabled, invalid, describedBy, onValue, onUnit, label }: {
  id: string; value: string; unit: SizeUnit; placeholder: string; disabled?: boolean; invalid?: boolean; describedBy?: string;
  onValue: (value: string) => void; onUnit: (unit: SizeUnit) => void; label: string;
}) {
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onValue(event.target.value)}
        className={cn(inputClass, "min-w-0 flex-1 tabular-nums")}
      />
      <div className={cn("w-24 shrink-0", disabled && "pointer-events-none opacity-50")}>
        <SelectMenu name={`${id}-unit`} ariaLabel={`${label} unit`} options={units} defaultValue={unit} onChange={(next) => onUnit(next === "MB" ? "MB" : "GB")} />
      </div>
    </div>
  );
}

export function StorageSettingsForm({ initial, defaultLimit, available, channel }: Props) {
  const ids = { limit: useId(), warning: useId(), error: useId() };
  const router = useRouter();
  const toast = useToast();
  const [saved, setSaved] = useState<FormValues>(initial);
  const [values, setValues] = useState<FormValues>(initial);
  const [error, setError] = useState<{ field: Field; message: string } | null>(null);
  const [alertNote, setAlertNote] = useState("");
  const [devices, setDevices] = useState(channel.devices);
  const [saving, startSave] = useTransition();
  const [testing, startTest] = useTransition();
  const [enabling, setEnabling] = useState(false);

  const dirty = JSON.stringify(values) !== JSON.stringify(saved);
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setError(null);
  };

  async function changeBrowserAlert(next: boolean) {
    setAlertNote("");
    if (!next) return set("alertBrowser", false);
    if (!channel.pushConfigured || !channel.publicKey) {
      setAlertNote("Browser notifications are not set up on this server yet (the VAPID keys are missing).");
      return;
    }
    if (classifyPushSupport(readPushEnvironment()) !== "supported") {
      setAlertNote("This browser cannot show notifications. Try Chrome, Edge, Firefox or Safari (on iPhone, add DawnClips to the home screen first).");
      return;
    }
    // The permission prompt appears now, because the owner just asked for browser alerts.
    setEnabling(true);
    const result = await enablePush(channel.publicKey);
    setEnabling(false);
    if (!result.ok) {
      setAlertNote(result.message);
      return;
    }
    setDevices((count) => Math.max(1, count));
    set("alertBrowser", true);
  }

  function save() {
    startSave(async () => {
      setError(null);
      const result = await saveStorageSettings({
        limit: { value: values.limitValue, unit: values.limitUnit },
        action: values.action,
        alertBrowser: values.alertBrowser,
        warningEnabled: values.warningEnabled,
        warning: { value: values.warningValue, unit: values.warningUnit },
      }).catch(() => ({ ok: false as const, message: "Could not save. Try again.", field: undefined }));
      if (!result.ok) {
        if (result.field) setError({ field: result.field, message: result.message });
        else toast(result.message, "error");
        return;
      }
      setSaved(values);
      toast(result.message);
      router.refresh();
    });
  }

  const err = (field: Field) => (error?.field === field ? error.message : null);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && available && !saving) save();
      }}
    >
      <Card id={ids.limit} title="Storage usage limit" description={`The most R2 storage you want to use. Leave it empty to use the default of ${defaultLimit} (set by R2_FREE_ALLOWANCE_GB).`}>
        <SizeInput
          id={`${ids.limit}-value`}
          label="Storage usage limit"
          value={values.limitValue}
          unit={values.limitUnit}
          placeholder={defaultLimit.replace(/ (MB|GB)$/, "")}
          invalid={Boolean(err("limit"))}
          describedBy={err("limit") ? ids.error : undefined}
          onValue={(value) => set("limitValue", value)}
          onUnit={(unit) => set("limitUnit", unit)}
        />
        {err("limit") ? <p id={ids.error} role="alert" className="mt-2 text-sm text-danger">{err("limit")}</p> : null}
        {values.limitValue.trim() ? (
          <button type="button" onClick={() => set("limitValue", "")} className="mt-2 text-xs font-medium text-accent-text hover:underline">
            Use the default ({defaultLimit})
          </button>
        ) : null}
      </Card>

      <Card id="when-reached" title="When storage limit is reached">
        <fieldset>
          <legend className="sr-only">When storage limit is reached</legend>
          <div className="space-y-2">
            {([
              { value: "alert", label: "Send alert only", hint: "Uploads keep working." },
              { value: "block_uploads", label: "Send alert and block new uploads", hint: "New videos, photo posts and comment images are refused until you raise the limit or free up space. Uploads already running can finish." },
            ] as const).map((option) => (
              <label
                key={option.value}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-xl border border-line px-3.5 py-3 transition-colors hover:bg-hover",
                  "has-[:checked]:border-accent-text has-[:checked]:bg-accent-soft has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-text",
                )}
              >
                <input
                  type="radio"
                  name="when-reached"
                  value={option.value}
                  checked={values.action === option.value}
                  onChange={() => set("action", option.value)}
                  className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{option.label}</span>
                  <span className="mt-0.5 block text-xs leading-5 text-muted">{option.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </Card>

      <Card id="send-alert" title="Send alert">
        <div className="-my-3">
          <Switch
            label="Web browser notification"
            description="Shows a notification in your browser when the limit (or the warning level) is reached, even when the dashboard is closed."
            checked={values.alertBrowser}
            disabled={enabling}
            onCheckedChange={(next) => void changeBrowserAlert(next)}
            trailing={enabling ? "Asking…" : values.alertBrowser ? "On" : "Off"}
          />
        </div>
        {alertNote ? <p role="alert" className="mt-2 text-sm text-danger">{alertNote}</p> : null}
        {values.alertBrowser ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-hover px-3 py-2">
            <p className="flex items-center gap-2 text-xs text-muted">
              <Bell aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              {devices > 0 ? `${devices} ${devices === 1 ? "browser is" : "browsers are"} subscribed.` : "No browser is subscribed yet."}
            </p>
            <Button
              variant="secondary"
              size="sm"
              loading={testing}
              onClick={() =>
                startTest(async () => {
                  const result = await sendTestStorageAlert().catch(() => ({ ok: false, message: "Could not send the test." }));
                  toast(result.message, result.ok ? "default" : "error");
                })
              }
            >
              {testing ? null : <Send aria-hidden="true" className="h-3.5 w-3.5" />}
              Send test
            </Button>
          </div>
        ) : null}
        <p className="mt-3 text-xs leading-5 text-muted">
          Browser notifications use the same permission and subscription as your DawnClips notifications, so a browser you turn this on in also receives those (switch them off in Settings → Notifications if you do not want that).
        </p>
      </Card>

      <Card id="storage-warning" title="Storage warning">
        <div className="-my-3">
          <Switch
            label="Remind me when storage usage reaches the configured value"
            description="An earlier alert, before the limit. It is sent as a browser notification, so it needs the switch above."
            checked={values.warningEnabled}
            onCheckedChange={(next) => set("warningEnabled", next)}
            trailing={values.warningEnabled ? "On" : "Off"}
          />
        </div>
        <div className="mt-3">
          <SizeInput
            id={`${ids.warning}-value`}
            label="Storage warning level"
            value={values.warningValue}
            unit={values.warningUnit}
            placeholder="Enter a number"
            disabled={!values.warningEnabled}
            invalid={Boolean(err("warning"))}
            describedBy={err("warning") ? `${ids.error}-w` : undefined}
            onValue={(value) => set("warningValue", value)}
            onUnit={(unit) => set("warningUnit", unit)}
          />
          {err("warning") ? <p id={`${ids.error}-w`} role="alert" className="mt-2 text-sm text-danger">{err("warning")}</p> : null}
          {values.warningEnabled && !values.alertBrowser ? <p className="mt-2 text-xs text-accent-text">Turn on Web browser notification above, or the warning has nowhere to go.</p> : null}
        </div>
      </Card>

      {!available ? (
        <p role="alert" className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent-text">
          Settings cannot be saved yet: run supabase/schema-phase20.sql in Supabase (SQL editor), then reload this page.
        </p>
      ) : null}
      {err("action") || err("alert") ? <p role="alert" className="text-sm text-danger">{err("action") ?? err("alert")}</p> : null}
      <div className="flex items-center gap-3">
        <Button type="submit" loading={saving} disabled={!dirty || !available}>Save changes</Button>
        {dirty ? (
          <Button variant="ghost" disabled={saving} onClick={() => { setValues(saved); setError(null); setAlertNote(""); }}>Discard</Button>
        ) : (
          <span role="status" className="text-xs text-muted">All changes saved</span>
        )}
      </div>
    </form>
  );
}
