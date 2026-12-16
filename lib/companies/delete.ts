import { bulkUpdate, getAll, update } from "@/lib/sheets/repository";
import type { TableName } from "@/lib/sheets/tables";
import { BLOCKING } from "./blocking";

/** Tabs that hold a company's own rows. Logs (SyncRuns, ImportChanges, ActivityLog) are kept as history. */
const OWNED: TableName[] = ["AdAccounts", "Campaigns", "AdSets", "Creatives", "CreativeSchedule", "DailyResults", "ImportBatches", "Budgets", "Targets", "CrmBoards", "Customers", "Secrets"];

export type CompanyData = Partial<Record<TableName, number>>;

/**
 * Real work data. A company with any of these can't be deleted (Ahmed's choice,
 * 2026-12-16): only empty companies go. Setup rows (ad accounts, tokens,
 * Monday board links) don't count and are removed with the company.
 */
export const blockingData = (counts: CompanyData) => BLOCKING.filter((t) => (counts[t] ?? 0) > 0);
export { BLOCKING };

/** How many rows of each kind belong to the company (shown before deleting). */
export async function companyDataCounts(companyId: string): Promise<CompanyData> {
  const out: CompanyData = {};
  for (const t of OWNED) {
    const rows = (await getAll(t).catch(() => [])) as { company_id?: string }[];
    const n = rows.filter((r) => r.company_id === companyId).length;
    if (n) out[t] = n;
  }
  return out;
}

/**
 * Deletes a company and everything it owns. Rows are marked is_deleted in the
 * Sheet (never erased), so they vanish from every screen and report but can be
 * brought back by hand. Tokens are blanked, not just hidden.
 */
export async function deleteCompanyCascade(companyId: string, actor: string): Promise<CompanyData> {
  const removed: CompanyData = {};
  const creativeIds = new Set((await getAll("Creatives")).filter((c) => c.company_id === companyId).map((c) => c.id));
  for (const t of OWNED) {
    const rows = ((await getAll(t).catch(() => [])) as { id: string; company_id?: string }[]).filter((r) => r.company_id === companyId);
    if (!rows.length) continue;
    const patch = t === "Secrets" ? { is_deleted: true, ciphertext: "", hint: "" } : t === "CrmBoards" ? { is_deleted: true, is_active: false } : { is_deleted: true };
    removed[t] = await bulkUpdate(t, rows.map((r) => ({ id: r.id, patch: patch as never })));
  }
  const versions = (await getAll("CreativeVersions")).filter((v) => creativeIds.has(v.creative_id));
  if (versions.length) removed.CreativeVersions = await bulkUpdate("CreativeVersions", versions.map((v) => ({ id: v.id, patch: { is_deleted: true } })));
  // Take the company off users' lists so no one keeps a dangling assignment.
  for (const u of (await getAll("Users")).filter((u) => u.company_ids.includes(companyId))) {
    await update("Users", u.id, { company_ids: u.company_ids.filter((id) => id !== companyId) } as never, actor);
  }
  await update("Companies", companyId, { is_deleted: true }, actor);
  return removed;
}
