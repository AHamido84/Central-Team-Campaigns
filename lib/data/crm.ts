import "server-only";
import { hasPermission, scopeToUser, type AuthUser } from "@/lib/auth/permissions";
import { maskPhone, MONDAY, MONDAY_SCOPE, parseRule } from "@/lib/crm/service";
import { addDays, diffDays } from "@/lib/dates";
import { parseFilters, type SearchParams } from "@/lib/filters";
import { getAll, schemaGaps } from "@/lib/sheets/repository";
import { tokenStatuses } from "@/lib/sync/credentials";
import type { Customer } from "@/types/entities";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
export const CUSTOMER_STATES = ["contacted", "notContacted", "sold", "notSold"] as const;
const PAGE_SIZE = 50;

export interface CrmCounts {
  customers: number;
  contacted: number;
  sold: number;
  amount: number;
}
const counts = (rows: Customer[]): CrmCounts => ({
  customers: rows.length,
  contacted: rows.filter((r) => r.contacted).length,
  sold: rows.filter((r) => r.sold).length,
  amount: Math.round(rows.reduce((s, r) => s + r.sale_amount, 0) * 100) / 100,
});

function groupBy(rows: Customer[], key: (r: Customer) => string, label: (k: string) => string, limit = 50) {
  const m = new Map<string, Customer[]>();
  for (const r of rows) {
    const k = key(r);
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m.entries()]
    .map(([id, list]) => ({ id, name: label(id), ...counts(list) }))
    .sort((a, b) => b.customers - a.customers)
    .slice(0, limit);
}

async function loadCustomers(user: AuthUser) {
  const [customers, boards, companies] = await Promise.all([getAll("Customers").catch(() => []), getAll("CrmBoards").catch(() => []), getAll("Companies")]);
  const active = new Set(boards.filter((b) => b.is_active).map((b) => b.board_id));
  return { customers: scopeToUser(user, customers.filter((c) => active.has(c.board_id))), boards: boards.filter((b) => b.is_active), companies };
}

/** The CRM overview: counts for the period, breakdowns, and one page of customers. */
export async function crmPageData(user: AuthUser, locale: string, sp: SearchParams) {
  const filters = parseFilters(sp);
  const board = one(sp.board);
  const q = one(sp.q).trim().toLowerCase();
  const state = (CUSTOMER_STATES as readonly string[]).includes(one(sp.state)) ? one(sp.state) : "";
  const page = Math.max(1, Number(one(sp.page)) || 1);

  const { customers, boards, companies } = await loadCustomers(user);
  const cName = new Map(companies.map((c) => [c.id, locale === "en" && c.name_en ? c.name_en : c.name_ar || c.name_en]));
  const bName = new Map(boards.map((b) => [b.board_id, b.board_name]));
  const base = customers.filter((c) => (!filters.company || c.company_id === filters.company) && (!board || c.board_id === board));
  const inRange = (from: string, to: string) => base.filter((c) => c.date >= from && c.date <= to);
  const cur = inRange(filters.from, filters.to);
  const days = diffDays(filters.from, filters.to) + 1;
  const prevTo = addDays(filters.from, -1);
  const prev = filters.compare ? counts(inRange(addDays(prevTo, -(days - 1)), prevTo)) : null;

  const daily = new Map<string, { date: string; customers: number; sold: number }>();
  for (let d = filters.from; d <= filters.to; d = addDays(d, 1)) daily.set(d, { date: d, customers: 0, sold: 0 });
  for (const c of cur) {
    const p = daily.get(c.date);
    if (p) {
      p.customers++;
      if (c.sold) p.sold++;
    }
  }

  const matches = cur
    .filter((c) => {
      if (state === "contacted" && !c.contacted) return false;
      if (state === "notContacted" && c.contacted) return false;
      if (state === "sold" && !c.sold) return false;
      if (state === "notSold" && c.sold) return false;
      if (!q) return true;
      return c.name.toLowerCase().includes(q) || c.phone.replace(/\D/g, "").includes(q.replace(/\D/g, "") || "\u0000") || c.campaign_text.toLowerCase().includes(q) || c.source_text.toLowerCase().includes(q);
    })
    .sort((a, b) => b.date.localeCompare(a.date) || Number(b.item_id) - Number(a.item_id));
  const fullPhone = hasPermission(user, "customer:phone");
  const list = matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((c) => ({
    id: c.id,
    item_id: c.item_id,
    board_id: c.board_id,
    name: c.name,
    phone: fullPhone ? c.phone : maskPhone(c.phone),
    date: c.date,
    company: cName.get(c.company_id) ?? "",
    board: bName.get(c.board_id) ?? "",
    status: c.status_text || c.group_name,
    contacted: c.contacted,
    sold: c.sold,
    amount: c.sale_amount,
    source: c.source_text,
    campaign: c.campaign_text,
  }));

  const integration = (await getAll("Integrations").catch(() => [])).find((i) => i.provider === MONDAY);
  const token = (await tokenStatuses(MONDAY)).find((s) => s.company_id === MONDAY_SCOPE) ?? null;
  const scopedCompanies = scopeToUser(user, companies.filter((c) => c.status !== "archived").map((c) => ({ ...c, company_id: c.id })));

  return {
    filters,
    board,
    q: one(sp.q),
    state,
    page,
    pages: Math.max(1, Math.ceil(matches.length / PAGE_SIZE)),
    total: matches.length,
    totals: counts(cur),
    prev,
    daily: [...daily.values()],
    byCompany: groupBy(cur, (c) => c.company_id, (k) => cName.get(k) ?? "—"),
    byBoard: groupBy(cur, (c) => c.board_id, (k) => bName.get(k) ?? k),
    bySource: groupBy(cur, (c) => c.source_text.trim(), (k) => k, 12),
    byCampaign: groupBy(cur, (c) => c.campaign_text.trim(), (k) => k, 12),
    list,
    fullPhone,
    options: {
      companies: scopedCompanies.map((c) => ({ id: c.id, name: cName.get(c.id) ?? "" })),
      boards: boards.filter((b) => scopedCompanies.some((c) => c.id === b.company_id)).map((b) => ({ id: b.board_id, name: b.board_name })),
    },
    setup: { token: !!token?.readable, boards: boards.length },
    lastSync: { at: integration?.last_sync_at ?? "", status: integration?.last_status ?? "", error: integration?.last_error ?? "", running: !!integration?.running_since },
  };
}
export type CrmPageData = Awaited<ReturnType<typeof crmPageData>>;

/** Linked boards with their saved mapping, for the boards screen. */
export async function crmBoardsData(user: AuthUser, locale: string) {
  const [boards, companies, customers, token, gaps] = await Promise.all([
    getAll("CrmBoards").catch(() => []),
    getAll("Companies"),
    getAll("Customers").catch(() => []),
    tokenStatuses(MONDAY),
    user.role === "Admin" ? schemaGaps(["CrmBoards", "Customers", "Secrets", "Integrations"]).catch(() => []) : Promise.resolve([] as string[]),
  ]);
  const cName = (id: string) => {
    const c = companies.find((x) => x.id === id);
    return c ? (locale === "en" && c.name_en ? c.name_en : c.name_ar || c.name_en) : "—";
  };
  return {
    isAdmin: user.role === "Admin",
    gaps,
    hasToken: !!token.find((s) => s.company_id === MONDAY_SCOPE)?.readable,
    companies: companies.filter((c) => c.status !== "archived").map((c) => ({ id: c.id, name: cName(c.id) })),
    boards: boards
      .filter((b) => b.is_active)
      .map((b) => ({
        ...b,
        company: cName(b.company_id),
        contacted: parseRule(b.contacted_rule),
        sale: parseRule(b.sale_rule),
        customers: customers.filter((c) => c.board_id === b.board_id).length,
      })),
  };
}
export type CrmBoardsData = Awaited<ReturnType<typeof crmBoardsData>>;

export async function crmSettingsData() {
  const [token, gaps] = await Promise.all([tokenStatuses(MONDAY), schemaGaps(["CrmBoards", "Customers", "Secrets", "Integrations"]).catch(() => [])]);
  return { token: token.find((s) => s.company_id === MONDAY_SCOPE) ?? null, gaps };
}
