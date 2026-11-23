import { cn } from "@/lib/utils";

/** One of the eight cards on the Settings page. The id is what the section navigation scrolls to. */
export function SettingsSection({
  id,
  title,
  description,
  danger,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className={cn("scroll-mt-28 border-b px-4 py-6 md:px-5 lg:scroll-mt-20", danger && "bg-danger-soft/40")}
    >
      <h2 id={`${id}-title`} className={cn("text-lg font-bold", danger && "text-danger")}>{title}</h2>
      {description ? <p className="mt-1 text-sm leading-6 text-muted">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}
