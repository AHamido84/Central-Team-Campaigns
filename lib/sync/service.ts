import { addDays, diffDays, todayISO } from "@/lib/dates";
import { writeResultRows } from "@/lib/import/service";
import { normalizeName } from "@/lib/import/normalize";
import { bulkUpdate, getAll, insert, nowIso, update } from "@/lib/sheets/repository";
import type { AdAccount, Campaign, SyncRun } from "@/types/entities";
import { appCredentials, companyTokens, saveCompanyToken } from "./credentials";
import { connectorFor } from "./registry";
import { ConnectorError, type ConnContext, type Connector, type FetchRange, type RemoteCampaign } from "./types";

/** Every run pulls the last N days again: Meta keeps adjusting recent days (attribution). */
export const DEFAULT_LOOKBACK_DAYS = 7;
export const MAX_BACKFILL_DAYS = 400;
/** Days per insights request. Smaller chunks keep each request well inside time limits. */
const CHUNK_DAYS = 15;
/** A run that started longer ago than this is treated as crashed. */
const STALE_MS = 15 * 60_000;

export interface SyncOptions {
  trigger: SyncRun["trigger"];
  actor: string;
  /** Only these ad accounts (default: every account with sync turned on). */
  accountIds?: string[];
  /** Only accounts of these companies (media buyers syncing their own companies). */
  companyIds?: string[];
  range?: FetchRange;
  /** Stop starting new accounts after this time (ms since epoch) so a request ends in time. */
  deadline?: number;
}

export interface AccountResult {
  accountId: string;
  accountName: string;
  companyId: string;
  status: SyncRun["status"] | "skipped";
  fetched: number;
  inserted: number;
  updated: number;
  unchanged: number;
  campaignsCreated: number;
  campaignsUpdated: number;
  error?: string;
}

export function defaultRange(today = todayISO()): FetchRange {
  return { since: addDays(today, -(DEFAULT_LOOKBACK_DAYS - 1)), until: today };
}

export function chunkRange(r: FetchRange, size = CHUNK_DAYS): FetchRange[] {
  const out: FetchRange[] = [];
  for (let s = r.since; s <= r.until; s = addDays(s, size)) {
    const e = addDays(s, size - 1);
    out.push({ since: s, until: e < r.until ? e : r.until });
  }
  return out;
}

export function validateRange(r: FetchRange): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.since) || !/^\d{4}-\d{2}-\d{2}$/.test(r.until)) return "badRange";
  if (r.since > r.until) return "badRange";
  if (r.until > todayISO()) return "badRange";
  if (diffDays(r.since, r.until) + 1 > MAX_BACKFILL_DAYS) return "rangeTooLong";
  return null;
}

/** Accounts that will sync: sync on, an external id, a platform with a connector. */
export async function syncableAccounts(opts: Pick<SyncOptions, "accountIds" | "companyIds"> = {}) {
  const [accounts, platforms, companies] = await Promise.all([getAll("AdAccounts"), getAll("Platforms"), getAll("Companies")]);
  const pName = new Map(platforms.map((p) => [p.id, p.name]));
  const activeCompany = new Set(companies.filter((c) => c.status !== "archived").map((c) => c.id));
  return accounts
    .filter((a) => (opts.accountIds ? opts.accountIds.includes(a.id) : a.sync_enabled))
    .filter((a) => !opts.companyIds || opts.companyIds.includes("*") || opts.companyIds.includes(a.company_id))
    .filter((a) => activeCompany.has(a.company_id) && a.external_account_id)
    .map((a) => ({ account: a, connector: connectorFor(pName.get(a.platform_id) ?? "") }))
    .filter((x): x is { account: AdAccount; connector: Connector } => !!x.connector);
}

/**
 * Updates campaigns that already exist here from what the platform reports:
 * status always, the external id when matched by name, and dates or budget
 * only when they are still empty (never overwrites what someone typed).
 */
async function refreshCampaigns(account: AdAccount, remote: RemoteCampaign[]): Promise<number> {
  const local = (await getAll("Campaigns")).filter((c) => c.company_id === account.company_id && c.platform_id === account.platform_id);
  const patches: { id: string; patch: Partial<Campaign> }[] = [];
  for (const r of remote) {
    const c = local.find((x) => x.external_campaign_id === r.externalId) ?? local.find((x) => !x.external_campaign_id && normalizeName(x.name) === normalizeName(r.name));
    if (!c) continue;
    const patch: Partial<Campaign> = {};
    if (!c.external_campaign_id) patch.external_campaign_id = r.externalId;
    if (r.status && r.status !== c.status) patch.status = r.status;
    if (!c.ad_account_id) patch.ad_account_id = account.id;
    if (!c.end_date && r.endDate) patch.end_date = r.endDate;
    if (!c.start_date && r.startDate) patch.start_date = r.startDate;
    if (!c.budget && r.budget) Object.assign(patch, { budget: r.budget, budget_type: r.budgetType ?? c.budget_type });
    if (Object.keys(patch).length) patches.push({ id: c.id, patch });
  }
  if (patches.length) await bulkUpdate("Campaigns", patches);
  return patches.length;
}

async function syncAccount(account: AdAccount, connector: Connector, ctx: ConnContext, range: FetchRange, opts: SyncOptions): Promise<AccountResult> {
  const res: AccountResult = { accountId: account.id, accountName: account.account_name, companyId: account.company_id, status: "running", fetched: 0, inserted: 0, updated: 0, unchanged: 0, campaignsCreated: 0, campaignsUpdated: 0 };
  const startedAt = nowIso();
  let batchId = "";
  // No token for this company: say so, but don't fill the log every 3 hours with it.
  if (!ctx.token && opts.trigger === "schedule") return { ...res, status: "failed", error: "notConfigured" };
  try {
    if (!ctx.token) throw new ConnectorError("notConfigured");
    const remote = await connector.listCampaigns(ctx, account.external_account_id);
    const byId = new Map(remote.map((c) => [c.externalId, c]));
    const rows = [];
    for (const chunk of chunkRange(range)) rows.push(...(await connector.fetchDaily(ctx, account.external_account_id, chunk)));
    res.fetched = rows.length;
    if (rows.length) {
      const w = await writeResultRows(
        { companyId: account.company_id, platformId: account.platform_id, label: `${connector.label} API · ${account.account_name}`, source: "api", actor: opts.actor, mediaBuyer: "" },
        rows,
        {
          skipUnchanged: true,
          campaignDefaults: (r) => {
            const c = byId.get(r.campaign_external_id);
            return {
              ad_account_id: account.id,
              notes: "Created by API sync",
              ...(c?.objective ? { objective: c.objective } : {}),
              ...(c?.status ? { status: c.status } : {}),
              ...(c?.budget ? { budget: c.budget, budget_type: c.budgetType ?? "daily" } : {}),
              ...(c?.startDate ? { start_date: c.startDate } : {}),
              ...(c?.endDate ? { end_date: c.endDate } : {}),
            };
          },
        },
      );
      batchId = w.batchId;
      Object.assign(res, { inserted: w.inserted, updated: w.updated, unchanged: w.unchanged ?? 0, campaignsCreated: w.campaignsCreated });
    }
    res.campaignsUpdated = await refreshCampaigns(account, remote);
    res.status = "success";
  } catch (e) {
    const key = e instanceof ConnectorError ? e.message : "unexpected";
    if (!(e instanceof ConnectorError)) console.error("[sync]", account.id, e);
    res.status = "failed";
    res.error = key.slice(0, 500);
  }
  // A scheduled run that changed nothing leaves no row, so the tab stays small.
  const changed = res.inserted || res.updated || res.campaignsCreated || res.campaignsUpdated;
  if (res.status === "failed" || changed || opts.trigger !== "schedule") {
    await insert(
      "SyncRuns",
      {
        provider: connector.key, ad_account_id: account.id, company_id: account.company_id, platform_id: account.platform_id, trigger: opts.trigger,
        date_from: range.since, date_to: range.until, started_at: startedAt, finished_at: nowIso(), status: res.status === "failed" ? "failed" : "success",
        rows_fetched: res.fetched, rows_inserted: res.inserted, rows_updated: res.updated, rows_unchanged: res.unchanged, import_batch_id: batchId,
        error: res.error ?? "", triggered_by: opts.actor,
      },
      opts.actor,
    );
  }
  return res;
}

async function integrationRow(provider: string) {
  const row = (await getAll("Integrations")).find((r) => r.provider === provider);
  return row ?? (await insert("Integrations", { provider, is_active: true, settings: "{}" }, "sync"));
}

/** Runs the sync for every matching account, one after another. One run per platform at a time. */
export async function runSync(opts: SyncOptions): Promise<{ range: FetchRange; results: AccountResult[]; remaining: number; busy: string[] }> {
  const range = opts.range ?? defaultRange();
  const bad = validateRange(range);
  if (bad) throw new ConnectorError(bad);
  const targets = await syncableAccounts(opts);
  const results: AccountResult[] = [];
  const busy: string[] = [];
  let remaining = 0;
  for (const provider of [...new Set(targets.map((t) => t.connector.key))]) {
    const row = await integrationRow(provider);
    if (row.running_since && Date.now() - new Date(row.running_since).getTime() < STALE_MS) {
      busy.push(provider);
      continue;
    }
    await update("Integrations", row.id, { running_since: nowIso() }, opts.actor);
    const mine: AccountResult[] = [];
    const [tokens, app] = await Promise.all([companyTokens(provider), appCredentials(provider)]);
    try {
      for (const { account, connector } of targets.filter((t) => t.connector.key === provider)) {
        if (opts.deadline && Date.now() > opts.deadline) {
          remaining++;
          continue;
        }
        const token = tokens.get(account.company_id) ?? "";
        const ctx: ConnContext = {
          token,
          app,
          save: async (next) => {
            if (!next || next === token) return;
            tokens.set(account.company_id, next);
            await saveCompanyToken(provider, account.company_id, next, "sync");
          },
        };
        mine.push(await syncAccount(account, connector, ctx, range, opts));
      }
    } finally {
      const failed = mine.filter((r) => r.status === "failed");
      const status = !mine.length ? "idle" : failed.length === mine.length ? "failed" : failed.length ? "partial" : "success";
      await update(
        "Integrations",
        row.id,
        { running_since: "", last_sync_at: nowIso(), last_status: status, last_error: failed.map((f) => `${f.accountName}: ${f.error}`).join(" | ").slice(0, 1000) },
        opts.actor,
      );
    }
    results.push(...mine);
  }
  return { range, results, remaining, busy };
}
