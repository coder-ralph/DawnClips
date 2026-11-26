"use client";

import { useClerk } from "@clerk/nextjs";
import { ArrowLeft, LogOut } from "lucide-react";
import { ActionMenu } from "@/components/ui/action-menu";
import { Avatar } from "@/components/ui/avatar";

/** The owner's avatar with the two ways out of the admin area: back to the app, and sign out. */
export function OwnerMenu({ name, imageUrl }: { name: string; imageUrl: string | null }) {
  const { signOut } = useClerk();
  return (
    <ActionMenu
      label="Owner account"
      title={name}
      buttonClassName="flex h-9 w-9 items-center justify-center rounded-full hover:bg-hover"
      items={[
        { label: "Back to DawnClips", icon: ArrowLeft, href: "/" },
        { label: "Sign out", icon: LogOut, separatorBefore: true, onSelect: () => void signOut({ redirectUrl: "/" }) },
      ]}
    >
      <Avatar src={imageUrl} name={name} size={32} />
    </ActionMenu>
  );
}
