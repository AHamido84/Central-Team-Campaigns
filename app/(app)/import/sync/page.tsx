import { getLocale, getTranslations } from "next-intl/server";
import { ImportTabs } from "@/components/import/import-tabs";
import { PageHeader } from "@/components/layout/page-header";
import { SyncPanel } from "@/components/import/sync-panel";
import { requirePage } from "@/lib/auth/session";
import { syncPageData } from "@/lib/data/sync";

export const metadata = { title: "Automatic sync" };
// "Sync now" runs as a Server Action on this page and can take a few minutes.
export const maxDuration = 300;

export default async function SyncPage() {
  const user = await requirePage("results:import");
  const locale = await getLocale();
  const [t, data] = await Promise.all([getTranslations(), syncPageData(user, locale)]);
  return (
    <>
      <PageHeader title={t("nav.import")} description={t("sync.subtitle")} />
      <ImportTabs active="sync" />
      <SyncPanel {...data} />
    </>
  );
}
