"use server";
import { revalidatePath } from "next/cache";
import { logActivity } from "@/lib/activity";
import { canAccessCompany } from "@/lib/auth/permissions";
import { authorize } from "@/lib/auth/session";
import { getById, update } from "@/lib/sheets";
import { initSheets } from "@/lib/sheets/init";
import { connContext, removeCompanyToken, saveAppCredentials, saveCompanyToken } from "@/lib/sync/credentials";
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

const TOKEN_RE = /^[A-Za-z0-9_\-|.]{20,1000}$/;

/**
 * Checks a company's token and lists the ad accounts it can read. With
 * `token` it checks that value (before saving); without, the saved one.
 */
export async function testConnectionAction(
  provider: string,
  companyId: string,
  token?: string,
): Promise<ActionResult<{ name: string; accounts: { id: string; name: string; currency: string; timezone: string }[] }>> {
  try {
    await authorize("settings:manage");
    const c = connectorByKey(provider);
    if (!c) return { ok: false, error: "notFound" };
    const ctx = await connContext(provider, companyId, token?.trim() || undefined);
    if (!ctx.token) return { ok: false, error: "notConfigured" };
    return { ok: true, data: await c.testConnection(ctx) };
  } catch (e) {
    return syncError(e);
  }
}

/** Saves a company's token encrypted, after checking it works. Admin only. */
export async function saveCompanyTokenAction(
  provider: string,
  companyId: string,
  token: string | Record<string, string>,
): Promise<ActionResult<{ name: string; accounts: number }>> {
  try {
    const user = await authorize("settings:manage");
    const c = connectorByKey(provider);
    const company = await getById("Companies", companyId);
    if (!c || !company) return { ok: false, error: "notFound" };
    let value: string;
    if (typeof token === "string") {
      value = token.trim();
      if (!TOKEN_RE.test(value)) return { ok: false, error: "badTokenFormat" };
    } else {
      // Several values (e.g. X: access token + secret), stored together as JSON.
      const fields = c.tokenFields ?? [];
      const clean = Object.fromEntries(fields.map((f) => [f.key, (token[f.key] ?? "").trim()]));
      if (fields.some((f) => !f.optional && !TOKEN_RE.test(clean[f.key]))) return { ok: false, error: "badTokenFormat" };
      value = JSON.stringify(clean);
    }
    const ctx = await connContext(provider, companyId, value);
    const info = await c.testConnection(ctx);
    await saveCompanyToken(provider, companyId, ctx.token, user.email, typeof token === "string" ? undefined : info.name || undefined);
    // The log says a token was set, never the token.
    await logActivity(user.email, "update", "Secret", companyId, { provider, owner: info.name, accounts: info.accounts.length });
    revalidatePath(`/companies/${companyId}`);
    revalidatePath("/import/sync");
    return { ok: true, data: { name: info.name, accounts: info.accounts.length } };
  } catch (e) {
    return syncError(e);
  }
}

export async function removeCompanyTokenAction(provider: string, companyId: string): Promise<ActionResult<null>> {
  try {
    const user = await authorize("settings:manage");
    await removeCompanyToken(provider, companyId, user.email);
    await logActivity(user.email, "delete", "Secret", companyId, { provider });
    revalidatePath(`/companies/${companyId}`);
    revalidatePath("/import/sync");
    return { ok: true, data: null };
  } catch (e) {
    return toError(e);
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

/** Saves a platform app's keys (client id / secret). Empty fields keep their saved value. Admin only. */
export async function saveAppCredentialsAction(provider: string, values: Record<string, string>): Promise<ActionResult<null>> {
  try {
    const user = await authorize("settings:manage");
    const c = connectorByKey(provider);
    if (!c?.appFields) return { ok: false, error: "notFound" };
    const allowed = new Set(c.appFields.map((f) => f.key));
    const clean = Object.fromEntries(Object.entries(values).filter(([k, v]) => allowed.has(k) && typeof v === "string" && v.length <= 2000));
    const merged = await saveAppCredentials(provider, clean, user.email);
    const missing = c.appFields.filter((f) => !f.optional && !merged[f.key]).map((f) => f.key);
    await logActivity(user.email, "update", "Secret", `${provider}:app`, { provider, fields: Object.keys(clean).filter((k) => clean[k]) });
    revalidatePath("/settings/ad-platforms");
    return missing.length ? { ok: false, error: `appKeysMissing:${missing.join(",")}` } : { ok: true, data: null };
  } catch (e) {
    return toError(e);
  }
}
