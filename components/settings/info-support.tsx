import { ChevronRight, Coffee, ExternalLink, FileText, Info, Shield, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { siteConfig } from "@/config/site";

const TITLE = "More Information & Support";

const rowClass =
  "flex min-h-14 items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-text";

function RowBody({
  icon: Icon,
  label,
  description,
  external,
  accent,
}: {
  icon: LucideIcon;
  label: string;
  description?: React.ReactNode;
  external?: boolean;
  accent?: boolean;
}) {
  return (
    <>
      <Icon aria-hidden="true" className={accent ? "h-5 w-5 shrink-0 text-accent-text" : "h-5 w-5 shrink-0"} />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">{label}</span>
        {description ? <span className="mt-0.5 block text-sm leading-5 text-muted">{description}</span> : null}
      </span>
      {external ? (
        <>
          <ExternalLink aria-hidden="true" className="h-4 w-4 shrink-0 text-muted" />
          <span className="sr-only">(opens in a new tab)</span>
        </>
      ) : (
        <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0 text-muted" />
      )}
    </>
  );
}

/**
 * About, Privacy, Terms and Support for screens without the sidebar's link line. That line (components/layout/app-shell.tsx)
 * only shows from `xl` up, so this section is hidden there: on any screen exactly one of the two is visible.
 */
export function InfoSupport() {
  return (
    <section id="info-support" aria-labelledby="info-support-title" className="border-b px-4 py-6 md:px-5 xl:hidden">
      <h2 id="info-support-title" className="text-lg font-bold">{TITLE}</h2>
      <ul className="-mx-2 mt-3">
        <li>
          <Link href="/about" className={rowClass}>
            <RowBody icon={Info} label="About" />
          </Link>
        </li>
        <li>
          <Link href="/privacy" className={rowClass}>
            <RowBody icon={Shield} label="Privacy" />
          </Link>
        </li>
        <li>
          <Link href="/terms" className={rowClass}>
            <RowBody icon={FileText} label="Terms" />
          </Link>
        </li>
        <li>
          <a href={siteConfig.supportUrl} target="_blank" rel="noopener noreferrer" className={rowClass}>
            <RowBody
              icon={Coffee}
              label="Support"
              description={
                <>
                  Buy coderralph a coffee <span aria-hidden="true">☕</span>
                </>
              }
              external
              accent
            />
          </a>
        </li>
      </ul>
    </section>
  );
}
