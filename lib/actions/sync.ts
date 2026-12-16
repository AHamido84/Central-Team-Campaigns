"use server";
import { revalidatePath } from "next/cache";
import { logActivity } from "@/lib/activity";
import { canAccessCompany } from "@/lib/auth/permissions";
import { authorize } from "@/lib/auth/session";
import { getById, update } from "@/lib/sheets";
import { initSheets } from "@/lib/sheets/init";
import { connectorByKey } from "@/lib/sync/registry";
import { runSync, type AccountResult } from "@/lib/sync/service";
import { ConnectorError, type FetchRange } from "@/lib/sync/types";
import { toError, type ActionResult } from "./result";

function syncError(e: unknown): ActionResult<never> {
  if (e instanceof ConnectorError) return { ok: false, error: e.message };
  return toError(e);
}

export interface SyncSummary {
  range: FetchRange;
  results: AccountResult[];
  remaining: number;
  busy: string[];
}

/**
 * "Sync now": pulls results for the chosen accounts (or every account with
 * sync on that the user can reach). A date range makes it a backfill.
 */
export async function syncNowAction(input: { accountIds?: string[]; companyId?: string; range?: FetchRange }): Promise<ActionResult<SyncSummary>> {
  try {
    const user = await authorize("results:sync", input.companyId);
    const companyIds = input.companyId ? [input.companyId] : user.role === "Admin" || user.role === "Manager" ? undefined : user.company_ids;
    const out = await runSync({
      trigger: input.range ? "backfill" : "manual",
      actor: user.email,
      accountIds: input.accountIds?.length ? input.accountIds : undefined,
      companyIds,
      range: input.range,
      deadline: Date.now() + 240_000,
    });
    await logActivity(user.email, "sync", "AdAccount", input.accountIds?.join(",") ?? "", {
      range: out.range,
      accounts: out.results.length,
      inserted: out.results.reduce((s, r) => s + r.inserted, 0),
      updated: out.results.reduce((s, r) => s + r.updated, 0),
      failed: out.results.filter((r) => r.status === "failed").length,
    });
    revalidatePath("/", "layout");
    return { ok: true, data: out };
  } catch (e) {
    return syncError(e);
  }
}

/** Checks the platform token and lists the ad accounts it can read. */
export async function testConnectionAction(provider: string): Promise<ActionResult<{ name: string; accounts: { id: string; name: string; currency: string; timezone: string }[] }>> {
  try {
    await authorize("settings:manage");
    const c = connectorByKey(provider);
    if (!c) return { ok: false, error: "notFound" };
    if (!c.isConfigured()) return { ok: false, error: "notConfigured" };
    return { ok: true, data: await c.testConnection() };
  } catch (e) {
    return syncError(e);
  }
}

/** Turns automatic sync on or off for one ad account. */
export async function setAccountSyncAction(accountId: string, enabled: boolean): Promise<ActionResult<null>> {
  try {
    const account = await getById("AdAccounts", accountId);
    if (!account) return { ok: false, error: "notFound" };
    const user = await authorize("company:manage", account.company_id);
    if (!canAccessCompany(user, account.company_id)) return { ok: false, error: "forbidden" };
    if (enabled && !account.external_account_id) return { ok: false, error: "missingAccountId" };
    await update("AdAccounts", accountId, { sync_enabled: enabled }, user.email);
    await logActivity(user.email, "update", "AdAccount", accountId, { sync_enabled: enabled });
    revalidatePath("/settings/integrations");
    revalidatePath(`/companies/${account.company_id}`);
    return { ok: true, data: null };
  } catch (e) {
    return toError(e);
  }
}

/** Adds new tabs and columns to the Google Sheet. Never removes or changes data. */
export async function upgradeSheetAction(): Promise<ActionResult<string[]>> {
  try {
    const user = await authorize("settings:manage");
    const log: string[] = [];
    await initSheets((m) => log.push(m));
    await logActivity(user.email, "update", "Sheet", "", { upgrade: log.filter((l) => /[+~]/.test(l)) });
    revalidatePath("/", "layout");
    return { ok: true, data: log.filter((l) => /^\s+[+~]/.test(l)).map((l) => l.trim()) };
  } catch (e) {
    return toError(e);
  }
}
