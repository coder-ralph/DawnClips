"use client";

import { useClerk } from "@clerk/nextjs";
import { ArrowLeft, LogOut, Settings } from "lucide-react";
import { ActionMenu } from "@/components/ui/action-menu";
import { Avatar } from "@/components/ui/avatar";

/** The owner's avatar with the admin menu: back to the app, Settings, and sign out. */
export function OwnerMenu({ name, imageUrl }: { name: string; imageUrl: string | null }) {
  const { signOut } = useClerk();
  return (
    <ActionMenu
      label="Owner account"
      title={name}
      buttonClassName="flex h-9 w-9 items-center justify-center rounded-full hover:bg-hover"
      items={[
        { label: "Back to DawnClips", icon: ArrowLeft, href: "/" },
        { label: "Settings", icon: Settings, href: "/admin/settings" },
        { label: "Sign out", icon: LogOut, separatorBefore: true, onSelect: () => void signOut({ redirectUrl: "/" }) },
      ]}
    >
      <Avatar src={imageUrl} name={name} size={32} />
    </ActionMenu>
  );
}
