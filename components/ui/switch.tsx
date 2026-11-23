/** Labelled on/off control that still submits as a normal checkbox (`value="on"`). */
export function Switch({
  name,
  label,
  description,
  defaultChecked,
  checked,
  onCheckedChange,
  disabled,
  trailing,
}: {
  /** Omit for a control that is not part of the form (it then never submits). */
  name?: string;
  label: string;
  description?: React.ReactNode;
  defaultChecked?: boolean;
  /** Pass `checked` with `onCheckedChange` to control it instead of `defaultChecked`. */
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  /** Short status shown beside the switch, such as "Public" or "Off". */
  trailing?: string;
}) {
  return (
    <label className={`flex items-start justify-between gap-4 py-3 ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{label}</span>
        {description ? <span className="mt-0.5 block text-sm leading-5 text-muted">{description}</span> : null}
      </span>
      <span className="mt-0.5 flex shrink-0 items-center gap-3">
        {trailing ? <span className="text-xs text-muted">{trailing}</span> : null}
        <span className="relative inline-flex h-6 w-11 shrink-0">
          <input
            type="checkbox"
            role="switch"
            name={name}
            value="on"
            {...(checked === undefined ? { defaultChecked } : { checked, onChange: (event: React.ChangeEvent<HTMLInputElement>) => onCheckedChange?.(event.target.checked) })}
            disabled={disabled}
            className="peer absolute inset-0 h-full w-full cursor-[inherit] appearance-none rounded-full bg-line-strong transition-colors checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-text"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white transition-transform peer-checked:translate-x-5"
          />
        </span>
      </span>
    </label>
  );
}
