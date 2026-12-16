"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { logActivity } from "@/lib/activity";
import { authorize } from "@/lib/auth/session";
import { boardDetail, boardItems, listBoards, mondayMe, type MondayBoardDetail, type MondayBoardInfo } from "@/lib/crm/monday";
import { MONDAY, MONDAY_SCOPE, boardColumns, itemToCustomer, maskPhone, mondayToken, runCrmSync, type BoardResult } from "@/lib/crm/service";
import { bulkUpdate, getAll, getById, insert, update } from "@/lib/sheets";
import { removeCompanyToken, saveCompanyToken } from "@/lib/sync/credentials";
import { ConnectorError } from "@/lib/sync/types";
import { CRM_RULE_KINDS, type CrmBoard } from "@/types/entities";
import { toError, type ActionResult } from "./result";

function crmError(e: unknown): ActionResult<never> {
  if (e instanceof ConnectorError) return { ok: false, error: e.message };
  return toError(e);
}

const revalidateCrm = () => revalidatePath("/crm", "layout");

/* ---------- Token (Admin) ---------- */

export async function testMondayAction(token?: string): Promise<ActionResult<{ name: string; account: string; boards: number }>> {
  try {
    await authorize("settings:manage");
    const value = token?.trim() || (await mondayToken());
    if (!value) return { ok: false, error: "notConfigured" };
    const me = await mondayMe(value);
    const boards = await listBoards(value);
    return { ok: true, data: { name: me.name, account: me.account, boards: boards.length } };
  } catch (e) {
    return crmError(e);
  }
}

export async function saveMondayTokenAction(token: string): Promise<ActionResult<{ name: string; account: string }>> {
  try {
    const user = await authorize("settings:manage");
    const value = token.trim();
    if (!/^[A-Za-z0-9_\-.]{20,2000}$/.test(value)) return { ok: false, error: "badTokenFormat" };
    const me = await mondayMe(value);
    await saveCompanyToken(MONDAY, MONDAY_SCOPE, value, user.email);
    await logActivity(user.email, "update", "Secret", MONDAY_SCOPE, { provider: MONDAY, owner: me.name, account: me.account });
    revalidateCrm();
    return { ok: true, data: { name: me.name, account: me.account } };
  } catch (e) {
    return crmError(e);
  }
}

export async function removeMondayTokenAction(): Promise<ActionResult<null>> {
  try {
    const user = await authorize("settings:manage");
    await removeCompanyToken(MONDAY, MONDAY_SCOPE, user.email);
    await logActivity(user.email, "delete", "Secret", MONDAY_SCOPE, { provider: MONDAY });
    revalidateCrm();
    return { ok: true, data: null };
  } catch (e) {
    return toError(e);
  }
}

/* ---------- Boards and mapping (Admin, Manager) ---------- */

export async function mondayBoardsAction(): Promise<ActionResult<MondayBoardInfo[]>> {
  try {
    await authorize("crm:manage");
    return { ok: true, data: await listBoards(await mondayToken()) };
  } catch (e) {
    return crmError(e);
  }
}

export async function mondayBoardAction(boardId: string): Promise<ActionResult<MondayBoardDetail>> {
  try {
    await authorize("crm:manage");
    return { ok: true, data: await boardDetail(await mondayToken(), boardId) };
  } catch (e) {
    return crmError(e);
  }
}

const ruleSchema = z.object({
  kind: z.enum(CRM_RULE_KINDS),
  column: z.string().max(100).default(""),
  values: z.array(z.string().max(200)).max(100).default([]),
});

const mappingSchema = z.object({
  board_id: z.string().regex(/^\d{1,20}$/),
  board_name: z.string().max(300),
  workspace_name: z.string().max(300).default(""),
  company_id: z.string().min(1, "required"),
  name_column: z.string().max(100).default(""),
  phone_column: z.string().max(100).default(""),
  date_column: z.string().max(100).default(""),
  campaign_column: z.string().max(100).default(""),
  lead_id_column: z.string().max(100).default(""),
  source_column: z.string().max(100).default(""),
  status_column: z.string().max(100).default(""),
  amount_column: z.string().max(100).default(""),
  contacted_rule: ruleSchema,
  sale_rule: ruleSchema,
});
export type BoardMappingInput = z.input<typeof mappingSchema>;

function toBoardRow(m: z.output<typeof mappingSchema>): Partial<CrmBoard> {
  return { ...m, contacted_rule: JSON.stringify(m.contacted_rule), sale_rule: JSON.stringify(m.sale_rule) };
}

export interface MappingPreview {
  sampled: number;
  total: number;
  withPhone: number;
  contacted: number;
  sold: number;
  amount: number;
  samples: { name: string; phone: string; date: string; status: string; contacted: boolean; sold: boolean; campaign: string }[];
}

/** Applies a mapping to the first 200 items, so the rules can be checked before saving. Nothing is written. */
export async function previewMappingAction(input: BoardMappingInput): Promise<ActionResult<MappingPreview>> {
  try {
    await authorize("crm:manage");
    const m = mappingSchema.parse(input);
    const board = { ...toBoardRow(m), id: "", is_active: true } as CrmBoard;
    const token = await mondayToken();
    const [{ items }, detail] = await Promise.all([boardItems(token, m.board_id, boardColumns(board), { limit: 200 }), boardDetail(token, m.board_id)]);
    const rows = items.map((i) => itemToCustomer(board, i));
    return {
      ok: true,
      data: {
        sampled: rows.length,
        total: detail.items_count,
        withPhone: rows.filter((r) => r.phone).length,
        contacted: rows.filter((r) => r.contacted).length,
        sold: rows.filter((r) => r.sold).length,
        amount: rows.reduce((s, r) => s + (r.sale_amount ?? 0), 0),
        samples: rows.slice(0, 8).map((r) => ({ name: r.name ?? "", phone: maskPhone(r.phone ?? ""), date: r.date ?? "", status: r.status_text ?? "", contacted: !!r.contacted, sold: !!r.sold, campaign: r.campaign_text ?? "" })),
      },
    };
  } catch (e) {
    return crmError(e);
  }
}

/** Saves the mapping for a board and pulls its customers right away. */
export async function saveBoardMappingAction(input: BoardMappingInput): Promise<ActionResult<{ result: BoardResult | null }>> {
  try {
    const user = await authorize("crm:manage");
    const m = mappingSchema.parse(input);
    if (!(await getById("Companies", m.company_id))) return { ok: false, error: "notFound" };
    const existing = (await getAll("CrmBoards", { includeDeleted: true })).find((b) => b.board_id === m.board_id);
    const data = { ...toBoardRow(m), is_active: true, is_deleted: false };
    if (existing) {
      await update("CrmBoards", existing.id, data, user.email);
      // A board moved to another company takes its customers with it.
      if (existing.company_id !== m.company_id) {
        const mine = (await getAll("Customers")).filter((c) => c.board_id === m.board_id);
        await bulkUpdate("Customers", mine.map((c) => ({ id: c.id, patch: { company_id: m.company_id } })));
      }
    } else {
      await insert("CrmBoards", data, user.email);
    }
    await logActivity(user.email, existing ? "update" : "create", "CrmBoard", m.board_id, { board: m.board_name, company: m.company_id });
    const out = await runCrmSync({ actor: user.email, boardIds: [m.board_id], deadline: Date.now() + 200_000 });
    revalidateCrm();
    return { ok: true, data: { result: out.results[0] ?? null } };
  } catch (e) {
    return crmError(e);
  }
}

/** Unlinks a board. Its customers are hidden, not deleted from Monday. */
export async function removeBoardAction(boardId: string): Promise<ActionResult<null>> {
  try {
    const user = await authorize("crm:manage");
    const row = (await getAll("CrmBoards")).find((b) => b.board_id === boardId);
    if (!row) return { ok: false, error: "notFound" };
    await update("CrmBoards", row.id, { is_active: false, is_deleted: true }, user.email);
    const mine = (await getAll("Customers")).filter((c) => c.board_id === boardId);
    await bulkUpdate("Customers", mine.map((c) => ({ id: c.id, patch: { is_deleted: true } })));
    await logActivity(user.email, "delete", "CrmBoard", boardId, { board: row.board_name, customers: mine.length });
    revalidateCrm();
    return { ok: true, data: null };
  } catch (e) {
    return toError(e);
  }
}

export async function crmSyncNowAction(boardIds?: string[]): Promise<ActionResult<{ results: BoardResult[]; busy: boolean; remaining: number }>> {
  try {
    const user = await authorize("crm:manage");
    const out = await runCrmSync({ actor: user.email, boardIds: boardIds?.length ? boardIds : undefined, deadline: Date.now() + 240_000 });
    await logActivity(user.email, "sync", "CrmBoard", boardIds?.join(",") ?? "", {
      boards: out.results.length,
      inserted: out.results.reduce((s, r) => s + r.inserted, 0),
      updated: out.results.reduce((s, r) => s + r.updated, 0),
      failed: out.results.filter((r) => r.status === "failed").length,
    });
    revalidateCrm();
    return { ok: true, data: out };
  } catch (e) {
    return crmError(e);
  }
}
