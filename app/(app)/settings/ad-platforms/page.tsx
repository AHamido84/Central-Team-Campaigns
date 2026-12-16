import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { AppKeysPanel } from "@/components/settings/app-keys-panel";
import { requirePage } from "@/lib/auth/session";
import { appCredentialStatus } from "@/lib/sync/credentials";
import { CONNECTORS } from "@/lib/sync/registry";

export const metadata = { title: "Ad platform apps" };

export default async function AdPlatformsPage() {
  await requirePage("settings:manage");
  const [t, h] = await Promise.all([getTranslations(), headers()]);
  const origin = (process.env.APP_URL || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`).replace(/\/$/, "");
  const platforms = await Promise.all(
    CONNECTORS.filter((c) => c.appFields?.length).map(async (c) => ({
      key: c.key,
      label: c.label,
      auth: c.auth,
      setupUrl: c.setupUrl ?? "",
      fields: c.appFields ?? [],
      saved: await appCredentialStatus(c.key),
      redirectUri: c.auth === "oauth" ? `${origin}/api/oauth/${c.key}/callback` : "",
    })),
  );
  return (
    <>
      <PageHeader title={t("settings.cards.adApps.title")} description={t("adApps.subtitle")} />
      <AppKeysPanel platforms={platforms} appUrlSet={!!process.env.APP_URL} />
    </>
  );
}
