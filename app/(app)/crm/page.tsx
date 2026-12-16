import { getLocale, getTranslations } from "next-intl/server";
import { CrmOverview } from "@/components/crm/crm-overview";
import { CrmTabs } from "@/components/crm/crm-tabs";
import { PageHeader } from "@/components/layout/page-header";
import { hasPermission } from "@/lib/auth/permissions";
import { requirePage } from "@/lib/auth/session";
import { crmPageData } from "@/lib/data/crm";
import type { SearchParams } from "@/lib/filters";
import { getSettings } from "@/lib/settings";

export const metadata = { title: "CRM" };
// "Sync now" runs as a Server Action on this page.
export const maxDuration = 300;

export default async function CrmPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const user = await requirePage("crm:view");
  const [sp, locale] = await Promise.all([searchParams, getLocale()]);
  const [t, data, settings] = await Promise.all([getTranslations(), crmPageData(user, locale, sp), getSettings()]);
  return (
    <>
      <PageHeader title={t("nav.crm")} description={t("crm.subtitle")} />
      <CrmTabs active="customers" user={user} />
      <CrmOverview data={data} canManage={hasPermission(user, "crm:manage")} currency={settings.default_currency || "SAR"} />
    </>
  );
}
