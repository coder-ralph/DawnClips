import { AdminNav } from "@/components/admin/admin-nav";
import { OwnerMenu } from "@/components/admin/owner-menu";
import { Logo } from "@/components/ui/logo";

export function AdminHeader({ name, imageUrl }: { name: string; imageUrl: string | null }) {
  return (
    <header>
      <div className="flex items-center gap-3 border-b pb-3">
        <Logo />
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted">Admin</span>
        <div className="ml-auto flex items-center gap-2">
          <span className="rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-semibold text-success">Owner</span>
          <OwnerMenu name={name} imageUrl={imageUrl} />
        </div>
      </div>
      <AdminNav />
    </header>
  );
}
