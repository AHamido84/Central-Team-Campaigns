import "server-only";
import { can, scopeToUser, type AuthUser } from "@/lib/auth/permissions";
import { getAll, schemaGaps } from "@/lib/sheets";
import { tokenStatuses } from "@/lib/sync/credentials";
import { connectorFor, CONNECTORS } from "@/lib/sync/registry";
import { defaultRange } from "@/lib/sync/service";

export interface SyncAccountRow {
  id: string;
  account_name: string;
  external_account_id: string;
  company_id: string;
  company_name: string;
  platform_name: string;
  connector: string; // "" = this platform has no API connector yet
  sync_enabled: boolean;
  last_run_at: string;
  last_status: string;
  last_error: string;
  can_manage: boolean;
}

export interface SyncRunRow {
  id: string;
  started_at: string;
  account_name: string;
  company_name: string;
  trigger: string;
  date_from: string;
  date_to: string;
  status: string;
  rows_inserted: number;
  rows_updated: number;
  rows_unchanged: number;
  error: string;
  triggered_by: string;
}

export async function syncPageData(user: AuthUser, locale: string) {
  const isAdmin = can(user, "settings:manage");
  const [accounts, companies, platforms, runs, integrations, gaps] = await Promise.all([
    getAll("AdAccounts"),
    getAll("Companies"),
    getAll("Platforms"),
    getAll("SyncRuns").catch(() => []),
    getAll("Integrations").catch(() => []),
    isAdmin ? schemaGaps(["AdAccounts", "Integrations", "SyncRuns", "Secrets"]).catch(() => []) : Promise.resolve([] as string[]),
  ]);
  const cName = new Map(companies.map((c) => [c.id, locale === "en" && c.name_en ? c.name_en : c.name_ar || c.name_en]));
  const pName = new Map(platforms.map((p) => [p.id, p.name]));
  const scoped = scopeToUser(user, accounts).filter((a) => companies.some((c) => c.id === a.company_id && c.status !== "archived"));
  const lastRun = new Map<string, (typeof runs)[number]>();
  for (const r of runs) {
    const prev = lastRun.get(r.ad_account_id);
    if (!prev || r.started_at > prev.started_at) lastRun.set(r.ad_account_id, r);
  }
  const rows: SyncAccountRow[] = scoped
    .map((a) => {
      const platform = pName.get(a.platform_id) ?? "";
      const run = lastRun.get(a.id);
      return {
        id: a.id,
        account_name: a.account_name,
        external_account_id: a.external_account_id,
        company_id: a.company_id,
        company_name: cName.get(a.company_id) ?? "",
        platform_name: platform,
        connector: connectorFor(platform)?.key ?? "",
        sync_enabled: a.sync_enabled,
        last_run_at: run?.finished_at || run?.started_at || "",
        last_status: run?.status ?? "",
        last_error: run?.error ?? "",
        can_manage: can(user, "company:manage", a.company_id),
      };
    })
    .sort((a, b) => a.company_name.localeCompare(b.company_name) || a.account_name.localeCompare(b.account_name));

  const visible = new Set(scoped.map((a) => a.id));
  const accName = new Map(accounts.map((a) => [a.id, a.account_name]));
  const recent: SyncRunRow[] = runs
    .filter((r) => visible.has(r.ad_account_id))
    .sort((a, b) => b.started_at.localeCompare(a.started_at))
    .slice(0, 30)
    .map((r) => ({
      id: r.id,
      started_at: r.started_at,
      account_name: accName.get(r.ad_account_id) ?? "",
      company_name: cName.get(r.company_id) ?? "",
      trigger: r.trigger,
      date_from: r.date_from,
      date_to: r.date_to,
      status: r.status,
      rows_inserted: r.rows_inserted,
      rows_updated: r.rows_updated,
      rows_unchanged: r.rows_unchanged,
      error: r.error,
      triggered_by: r.triggered_by,
    }));

  const statuses = new Map(await Promise.all(CONNECTORS.map(async (c) => [c.key, await tokenStatuses(c.key)] as const)));
  const companyRows = companies
    .filter((c) => c.status !== "archived" && scoped.some((a) => a.company_id === c.id))
    .map((c) => ({
      id: c.id,
      name: cName.get(c.id) ?? "",
      accounts: rows.filter((a) => a.company_id === c.id && a.connector).length,
      enabled: rows.filter((a) => a.company_id === c.id && a.connector && a.sync_enabled).length,
      tokens: Object.fromEntries(CONNECTORS.map((k) => [k.key, statuses.get(k.key)?.find((s) => s.company_id === c.id) ?? null])),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const providers = CONNECTORS.map((c) => {
    const row = integrations.find((i) => i.provider === c.key);
    return {
      key: c.key,
      label: c.label,
      companiesWithToken: companyRows.filter((x) => x.tokens[c.key]?.readable).length,
      last_sync_at: row?.last_sync_at ?? "",
      last_status: row?.last_status ?? "",
      last_error: row?.last_error ?? "",
      running: !!row?.running_since,
    };
  });

  return { accounts: rows, runs: recent, providers, companies: companyRows, isAdmin, gaps, defaultRange: defaultRange(), cronConfigured: (process.env.CRON_SECRET ?? "").length >= 16 };
}

export type SyncPageData = Awaited<ReturnType<typeof syncPageData>>;
