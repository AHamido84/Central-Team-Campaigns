import { getTranslations } from "next-intl/server";
import { CrmTabs } from "@/components/crm/crm-tabs";
import { MondayTokenCard } from "@/components/crm/monday-token-card";
import { SheetGapsBanner } from "@/components/crm/sheet-gaps-banner";
import { PageHeader } from "@/components/layout/page-header";
import { requirePage } from "@/lib/auth/session";
import { crmSettingsData } from "@/lib/data/crm";

export const metadata = { title: "CRM settings" };

export default async function CrmSettingsPage() {
  const user = await requirePage("settings:manage");
  const [t, data] = await Promise.all([getTranslations(), crmSettingsData()]);
  return (
    <>
      <PageHeader title={t("nav.crm")} description={t("crm.token.subtitle")} />
      <CrmTabs active="settings" user={user} />
      <div className="space-y-6">
        <SheetGapsBanner gaps={data.gaps} />
        <MondayTokenCard status={data.token} />
      </div>
    </>
  );
}
