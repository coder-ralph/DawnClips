import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { isAdminPath, isOwner } from "@/lib/admin/owner";

/**
 * Clerk's session handling, plus the first of the admin area's owner checks. Page output streams, so a gate inside the
 * page can only draw "not found" after a 200 has been sent; here the answer is a real status before anything renders:
 * signed-out visitors are redirected to sign in, and anyone but the owner gets the ordinary 404 page (a rewrite to a path
 * that does not exist, so it does not confirm that /admin is there). The layout, the sections, the data functions and
 * the Server Action check the owner again on their own (lib/admin/auth.ts); this check is not the only one.
 */
export default clerkMiddleware(async (auth, req) => {
  if (!isAdminPath(req.nextUrl.pathname)) return;
  const { userId } = await auth();
  if (!userId) {
    const signIn = new URL("/sign-in", req.url);
    signIn.searchParams.set("redirect_url", "/admin");
    return NextResponse.redirect(signIn);
  }
  if (!isOwner(userId, process.env.ADMIN_USER_ID)) return NextResponse.rewrite(new URL("/_not-found-admin", req.url));
});

export const config = {
  matcher: [
    // Clerk's Frontend API proxy (used automatically on *.vercel.app with production keys). Its paths end in
    // .js and would otherwise be skipped by the static-file rule below, returning an HTML 404 for clerk-js.
    "/__clerk/(.*)",
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
