import { getLocale, getTranslations } from "next-intl/server";
import { BoardsPanel } from "@/components/crm/boards-panel";
import { CrmTabs } from "@/components/crm/crm-tabs";
import { PageHeader } from "@/components/layout/page-header";
import { requirePage } from "@/lib/auth/session";
import { crmBoardsData } from "@/lib/data/crm";

export const metadata = { title: "CRM boards" };
// Saving a mapping pulls the board's customers right away.
export const maxDuration = 300;

export default async function CrmBoardsPage() {
  const user = await requirePage("crm:manage");
  const locale = await getLocale();
  const [t, data] = await Promise.all([getTranslations(), crmBoardsData(user, locale)]);
  return (
    <>
      <PageHeader title={t("nav.crm")} description={t("crm.boards.subtitle")} />
      <CrmTabs active="boards" user={user} />
      <BoardsPanel data={data} />
    </>
  );
}
