import { Check, CircleCheck } from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { buttonClasses } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";
import { siteConfig } from "@/config/site";
import { receiptCookie, verifyReceipt } from "@/lib/deletion-receipt";

export const metadata: Metadata = {
  title: "Account deleted",
  robots: { index: false, follow: false },
};

const removed = ["Profile & MLBB ID removed", "Clips, posts & comments erased", "Active sessions signed out"];

async function Confirmation() {
  // Public (no sign-in: the account no longer exists), but only after a deletion has just succeeded in this browser.
  const receipt = (await cookies()).get(receiptCookie)?.value;
  if (!(await verifyReceipt(process.env.CLERK_SECRET_KEY, receipt))) redirect("/");

  return (
    <section
      aria-labelledby="deleted-heading"
      className="w-full max-w-[440px] rounded-2xl border bg-card/60 p-6 sm:p-7"
    >
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-accent/30 bg-accent-soft text-accent-text">
        <CircleCheck aria-hidden="true" className="h-6 w-6" />
      </span>
      <div className="mt-4 text-center">
        <h1 id="deleted-heading" className="text-xl font-semibold leading-7 tracking-tight text-foreground sm:text-[21px]">
          Your account has been deleted
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Your DawnClips profile, gameplay clips, photo posts, comments, and sign-in credentials have been permanently removed.
        </p>
      </div>

      <ul className="mt-5 divide-y divide-[var(--border)] rounded-xl border bg-background text-[13px]">
        {removed.map((item) => (
          <li key={item} className="flex items-center gap-2.5 px-3.5 py-2.5 text-foreground">
            <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span>{item}</span>
          </li>
        ))}
      </ul>

      <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <Link href="/" className={buttonClasses({ size: "lg", fullWidth: true })}>
          Back to Home
        </Link>
        <Link href="/explore" className={buttonClasses({ variant: "secondary", size: "lg", fullWidth: true })}>
          Explore clips
        </Link>
      </div>

      <p className="mt-5 border-t pt-4 text-center text-[13px] text-muted">
        Want to start fresh?{" "}
        <Link href="/sign-up" className="ml-1 font-medium text-foreground underline-offset-4 hover:underline">
          Create a new account
        </Link>
      </p>
    </section>
  );
}

export default function AccountDeletedPage() {
  return (
    <main className="auth-backdrop flex min-h-dvh flex-col items-center justify-between px-4 py-10">
      <div aria-hidden="true" className="hidden h-4 sm:block" />
      <div className="flex w-full flex-col items-center">
        <div className="mb-7">
          <Logo />
        </div>
        <Suspense fallback={<div className="h-[420px] w-full max-w-[440px] rounded-2xl bg-card" />}>
          <Confirmation />
        </Suspense>
      </div>
      <p className="mx-auto max-w-[440px] pt-8 text-center text-[11px] leading-relaxed text-muted">{siteConfig.disclaimer}</p>
    </main>
  );
}
