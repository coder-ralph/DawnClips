import type { Metadata } from "next";
import { auth, currentUser } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ToastProvider } from "@/components/ui/toast";
import { AdminHeader } from "@/components/admin/admin-header";
import { AdminFrameSkeleton } from "@/components/admin/skeletons";
import { AdminAccessError, assertOwner } from "@/lib/admin/auth";

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Admin" },
  robots: { index: false, follow: false },
};

/**
 * The owner-only gate. Signed-out visitors are sent to sign in and brought back; a signed-in account that is not the
 * owner gets the ordinary "not found" page. This is one of several checks, not the only one: every section and every
 * data function checks the owner again (lib/admin/auth.ts), because a layout is not re-rendered on every navigation.
 */
async function OwnerFrame({ children }: { children: React.ReactNode }) {
  const { userId } = await auth();
  if (!userId) redirect(`/sign-in?redirect_url=${encodeURIComponent("/admin")}`);
  try {
    await assertOwner();
  } catch (error) {
    if (error instanceof AdminAccessError) notFound();
    throw error;
  }
  const user = await currentUser();
  const name = user?.fullName || user?.username || "Owner";
  return (
    <>
      <AdminHeader name={name} imageUrl={user?.hasImage ? user.imageUrl : null} />
      <main className="mt-5">{children}</main>
    </>
  );
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <div className="min-h-dvh bg-background text-foreground">
        <div className="mx-auto w-full max-w-5xl px-4 pb-10 pt-4 md:px-6">
          <Suspense fallback={<AdminFrameSkeleton />}>
            <OwnerFrame>{children}</OwnerFrame>
          </Suspense>
        </div>
      </div>
    </ToastProvider>
  );
}
