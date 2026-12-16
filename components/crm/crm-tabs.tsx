import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { hasPermission, type AuthUser, type Permission } from "@/lib/auth/permissions";
import { cn } from "@/lib/utils";

const TABS: [string, string, Permission][] = [
  ["customers", "/crm", "crm:view"],
  ["boards", "/crm/boards", "crm:manage"],
  ["settings", "/crm/settings", "settings:manage"],
];

export async function CrmTabs({ active, user }: { active: string; user: AuthUser }) {
  const t = await getTranslations("crm.tabs");
  const tabs = TABS.filter(([, , p]) => hasPermission(user, p));
  if (tabs.length < 2) return null;
  return (
    <nav className="mb-6 inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-xl bg-muted p-1">
      {tabs.map(([k, href]) => (
        <Link key={k} href={href} className={cn("whitespace-nowrap rounded-lg px-3 py-1.5 text-sm", k === active ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {t(k)}
        </Link>
      ))}
    </nav>
  );
}
