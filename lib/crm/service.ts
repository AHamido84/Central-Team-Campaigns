import { APP_TIME_ZONE } from "@/i18n/config";
import { bulkUpdate, getAll, insert, nowIso, update, upsertMany } from "@/lib/sheets/repository";
import { companyToken } from "@/lib/sync/credentials";
import { ConnectorError } from "@/lib/sync/types";
import type { CrmBoard, CrmRule, Customer } from "@/types/entities";
import { boardItems, type MondayItem } from "./monday";

/** Monday has one account for the whole group, so its token is saved once, not per company. */
export const MONDAY = "monday";
export const MONDAY_SCOPE = "*";
const STALE_MS = 15 * 60_000;

export const mondayToken = () => companyToken(MONDAY, MONDAY_SCOPE);

export function parseRule(json: string): CrmRule {
  try {
    const r = JSON.parse(json || "{}") as CrmRule;
    return { kind: r.kind ?? "none", column: r.column ?? "", values: Array.isArray(r.values) ? r.values.map(String) : [] };
  } catch {
    return { kind: "none", column: "", values: [] };
  }
}

const norm = (s: string) => s.trim().toLowerCase();

export function matchRule(rule: CrmRule, item: Pick<MondayItem, "group" | "values">): boolean {
  if (rule.kind === "group") return !!item.group && (rule.values ?? []).includes(item.group.id);
  if (!rule.column) return false;
  const text = item.values[rule.column] ?? "";
  if (rule.kind === "notEmpty") return text.trim() !== "";
  if (rule.kind === "values") {
    const want = new Set((rule.values ?? []).map(norm));
    // Dropdowns hold several labels: "A, B".
    return text.split(",").some((part) => want.has(norm(part))) || want.has(norm(text));
  }
  return false;
}

/** Keeps the full number, in one shape: +9665XXXXXXXX for Saudi mobiles, digits with + otherwise. */
export function normalizePhone(raw: string): string {
  let s = raw.replace(/[^\d+]/g, "");
  if (!s) return "";
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  if (/^05\d{8}$/.test(s)) s = `+966${s.slice(1)}`;
  else if (/^5\d{8}$/.test(s)) s = `+966${s}`;
  else if (/^9665\d{8}$/.test(s)) s = `+${s}`;
  return s;
}

/** "+966501234567" → "•••• 4567" */
export const maskPhone = (p: string) => (p ? `•••• ${p.slice(-4)}` : "");

function riyadhDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: APP_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

const amountOf = (text: string) => {
  const n = Number(text.replace(/[^\d.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

/** Columns to ask Monday for, so a board with 60 columns doesn't send all of them. */
export function boardColumns(b: CrmBoard): string[] {
  const rules = [parseRule(b.contacted_rule), parseRule(b.sale_rule)].filter((r) => r.kind !== "group").map((r) => r.column ?? "");
  return [b.name_column, b.phone_column, b.date_column, b.campaign_column, b.lead_id_column, b.source_column, b.status_column, b.amount_column, ...rules].filter(Boolean);
}

export function itemToCustomer(b: CrmBoard, item: MondayItem): Partial<Customer> {
  const v = (col: string) => (col ? (item.values[col] ?? "") : "");
  const sold = matchRule(parseRule(b.sale_rule), item);
  const dateText = v(b.date_column);
  return {
    row_key: `${b.board_id}:${item.id}`,
    board_id: b.board_id,
    item_id: item.id,
    company_id: b.company_id,
    name: (b.name_column ? v(b.name_column) : "") || item.name,
    phone: normalizePhone(v(b.phone_column)),
    date: /^\d{4}-\d{2}-\d{2}/.test(dateText) ? dateText.slice(0, 10) : riyadhDate(item.created_at),
    group_name: item.group?.title ?? "",
    status_text: v(b.status_column),
    // A sale means someone talked to the customer.
    contacted: sold || matchRule(parseRule(b.contacted_rule), item),
    sold,
    sale_amount: sold ? amountOf(v(b.amount_column)) : 0,
    source_text: v(b.source_column),
    campaign_text: v(b.campaign_column),
    lead_id: v(b.lead_id_column).replace(/\D/g, ""),
    monday_updated_at: item.updated_at,
  };
}

const COMPARE = ["company_id", "name", "phone", "date", "group_name", "status_text", "contacted", "sold", "sale_amount", "source_text", "campaign_text", "lead_id"];

export interface BoardResult {
  boardId: string;
  name: string;
  status: "success" | "failed" | "partial";
  fetched: number;
  inserted: number;
  updated: number;
  unchanged: number;
  removed: number;
  error?: string;
}

/** Pulls every item of one linked board into Customers. Items gone from Monday are hidden here too. */
export async function syncBoard(b: CrmBoard, token: string, actor: string, deadline?: number): Promise<BoardResult> {
  const base = { boardId: b.board_id, name: b.board_name, fetched: 0, inserted: 0, updated: 0, unchanged: 0, removed: 0 };
  try {
    const { items, complete } = await boardItems(token, b.board_id, boardColumns(b), { deadline });
    const rows = items.map((i) => itemToCustomer(b, i));
    // Keep a hand-made campaign link: only the fields above are written.
    const res = await upsertMany("Customers", "row_key", rows, actor, { compare: COMPARE });
    let removed = 0;
    if (complete) {
      const seen = new Set(rows.map((r) => r.row_key));
      const gone = (await getAll("Customers")).filter((c) => c.board_id === b.board_id && !seen.has(c.row_key));
      if (gone.length) removed = await bulkUpdate("Customers", gone.map((c) => ({ id: c.id, patch: { is_deleted: true } })));
    }
    const status = complete ? "success" : "partial";
    await update("CrmBoards", b.id, { items_count: items.length, last_sync_at: nowIso(), last_status: status, last_error: complete ? "" : "timeout" }, actor);
    return { ...base, status, fetched: items.length, inserted: res.inserted.length, updated: res.updated.length, unchanged: res.unchanged, removed };
  } catch (e) {
    const error = e instanceof ConnectorError ? e.message : (e as Error).message || "unexpected";
    if (!(e instanceof ConnectorError)) console.error("[crm sync]", b.board_id, e);
    await update("CrmBoards", b.id, { last_sync_at: nowIso(), last_status: "failed", last_error: error.slice(0, 500) }, actor).catch(() => null);
    return { ...base, status: "failed", error };
  }
}

async function lockRow() {
  const row = (await getAll("Integrations")).find((i) => i.provider === MONDAY);
  return row ?? (await insert("Integrations", { provider: MONDAY, is_active: true, settings: "{}" }, "sync"));
}

/** Syncs every active linked board (or the given ones). One run at a time. */
export async function runCrmSync(opts: { actor: string; boardIds?: string[]; deadline?: number }): Promise<{ results: BoardResult[]; busy: boolean; remaining: number }> {
  const boards = (await getAll("CrmBoards").catch(() => [])).filter((b) => b.is_active && b.company_id && (!opts.boardIds || opts.boardIds.includes(b.board_id)));
  if (!boards.length) return { results: [], busy: false, remaining: 0 };
  const token = await mondayToken();
  if (!token) throw new ConnectorError("notConfigured");
  const row = await lockRow();
  if (row.running_since && Date.now() - new Date(row.running_since).getTime() < STALE_MS) return { results: [], busy: true, remaining: 0 };
  await update("Integrations", row.id, { running_since: nowIso() }, opts.actor);
  const results: BoardResult[] = [];
  let remaining = 0;
  try {
    for (const b of boards) {
      if (opts.deadline && Date.now() > opts.deadline) {
        remaining++;
        continue;
      }
      results.push(await syncBoard(b, token, opts.actor, opts.deadline));
    }
  } finally {
    const failed = results.filter((r) => r.status === "failed");
    const status = !results.length ? "idle" : failed.length === results.length ? "failed" : failed.length ? "partial" : "success";
    await update(
      "Integrations",
      row.id,
      { running_since: "", last_sync_at: nowIso(), last_status: status, last_error: failed.map((f) => `${f.name}: ${f.error}`).join(" | ").slice(0, 1000) },
      opts.actor,
    );
  }
  return { results, busy: false, remaining };
}
