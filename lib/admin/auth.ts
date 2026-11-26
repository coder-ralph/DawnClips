import "server-only";
import { auth } from "@clerk/nextjs/server";
import { notFound } from "next/navigation";
import { isOwner } from "@/lib/admin/owner";

/**
 * Owner-only authorization, checked on the server from the Clerk session. Nothing in the admin area trusts the page
 * around it: the layout, every page section, every data function and every Server Action call this on their own, so a
 * layout that is not re-rendered on navigation, or a function called from somewhere new, can never become a way in.
 */
export class AdminAccessError extends Error {
  constructor() {
    super("Not allowed.");
    this.name = "AdminAccessError";
  }
}

/** Throws unless the signed-in user is the owner named by ADMIN_USER_ID. For data functions and Server Actions. */
export async function assertOwner() {
  const { userId } = await auth();
  if (!isOwner(userId, process.env.ADMIN_USER_ID)) throw new AdminAccessError();
  return { userId: userId as string };
}

/** For pages: anyone but the owner gets the ordinary "not found" page, which does not confirm that /admin exists. */
export async function ownerOrNotFound() {
  try {
    return await assertOwner();
  } catch (error) {
    if (error instanceof AdminAccessError) notFound();
    throw error;
  }
}
