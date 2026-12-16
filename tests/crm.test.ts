import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setBackend } from "@/lib/sheets/client";
import { invalidate } from "@/lib/sheets/cache";
import { initSheets } from "@/lib/sheets/init";
import { MemorySheetBackend } from "@/lib/sheets/memory-backend";
import * as repo from "@/lib/sheets/repository";
import { saveCompanyToken } from "@/lib/sync/credentials";
import { columnLabels, valueText, type MondayItem } from "@/lib/crm/monday";
import { itemToCustomer, matchRule, MONDAY, MONDAY_SCOPE, normalizePhone, runCrmSync } from "@/lib/crm/service";
import { crmPageData } from "@/lib/data/crm";
import type { AuthUser } from "@/lib/auth/permissions";
import type { CrmBoard } from "@/types/entities";

const admin: AuthUser = { id: "u", email: "admin@x.com", name: "A", role: "Admin", company_ids: ["*"] };
const viewer: AuthUser = { id: "v", email: "v@x.com", name: "V", role: "Viewer", company_ids: [] };

type RawItem = { id: string; name: string; created_at: string; updated_at: string; group: { id: string; title: string }; column_values: { id: string; type: string; text: string | null; value: string | null }[] };
const raw = (id: string, name: string, phone: string, status: string, group = "g_new", created = "2026-12-05T10:00:00Z", amount = ""): RawItem => ({
  id,
  name,
  created_at: created,
  updated_at: created,
  group: { id: group, title: group === "g_bought" ? "تم الشراء" : "جديد" },
  column_values: [
    { id: "phone", type: "phone", text: phone, value: JSON.stringify({ phone, countryShortName: "SA" }) },
    { id: "status", type: "status", text: status, value: null },
    { id: "camp", type: "text", text: "CMP-DEC-01", value: null },
    { id: "amount", type: "numbers", text: amount, value: amount ? JSON.stringify(amount) : null },
  ],
});

let items: RawItem[] = [];
let companyId = "";
let calls: { query: string; variables: Record<string, unknown>; auth: string; version: string }[] = [];

function mockMonday() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { query: string; variables: Record<string, unknown> };
    const headers = init?.headers as Record<string, string>;
    calls.push({ ...body, auth: headers.Authorization, version: headers["API-Version"] });
    // Two pages of 2 items, to exercise the cursor.
    if (body.query.includes("next_items_page")) return Response.json({ data: { next_items_page: { cursor: null, items: items.slice(2) } } });
    if (body.query.includes("items_page")) return Response.json({ data: { boards: [{ items_page: { cursor: items.length > 2 ? "c1" : null, items: items.slice(0, 2) } }] } });
    return Response.json({ errors: [{ message: "unexpected" }] });
  });
}

async function linkBoard(): Promise<CrmBoard> {
  return repo.insert(
    "CrmBoards",
    {
      board_id: "5098198585",
      board_name: "إغلاق - الرياض",
      company_id: companyId,
      is_active: true,
      phone_column: "phone",
      status_column: "status",
      campaign_column: "camp",
      amount_column: "amount",
      contacted_rule: JSON.stringify({ kind: "values", column: "status", values: ["تم التواصل", "مهتم"] }),
      sale_rule: JSON.stringify({ kind: "group", values: ["g_bought"] }),
    },
    "t",
  );
}

beforeEach(async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "crm-")), "db.json");
  setBackend(new MemorySheetBackend(file));
  invalidate();
  await initSheets(() => {});
  process.env.AUTH_SECRET = "crm-test-secret-".repeat(3);
  companyId = (await repo.insert("Companies", { name_ar: "بشاير", currency: "SAR" }, "t")).id;
  await saveCompanyToken(MONDAY, MONDAY_SCOPE, "eyJhbGciOiJIUzI1NiJ9.monday-token-value", "admin@x.com");
  calls = [];
  items = [
    raw("1", "أحمد", "0501234567", "جديد"),
    raw("2", "سارة", "+966 55 111 2222", "تم التواصل"),
    raw("3", "خالد", "00966533334444", "مهتم", "g_bought", "2026-12-06T22:30:00Z", "12,500"),
  ];
});

afterEach(() => vi.restoreAllMocks());

describe("Monday mapping", () => {
  it("normalizes Saudi numbers and keeps them whole", () => {
    expect(normalizePhone("0501234567")).toBe("+966501234567");
    expect(normalizePhone("+966 55 111 2222")).toBe("+966551112222");
    expect(normalizePhone("00966533334444")).toBe("+966533334444");
    expect(normalizePhone("501234567")).toBe("+966501234567");
    expect(normalizePhone("+20 100 123 4567")).toBe("+201001234567");
    expect(normalizePhone("")).toBe("");
  });

  it("reads labels and display text from Monday columns", () => {
    expect(columnLabels("status", JSON.stringify({ labels: { "0": "جديد", "1": "تم التواصل" } }))).toEqual(["جديد", "تم التواصل"]);
    expect(columnLabels("dropdown", JSON.stringify({ labels: [{ id: 1, name: "Meta" }] }))).toEqual(["Meta"]);
    expect(valueText({ type: "checkbox", text: "", value: '{"checked":true}' })).toBe("v");
    expect(valueText({ type: "mirror", text: null, value: null, display_value: "حملة ديسمبر" })).toBe("حملة ديسمبر");
  });

  it("applies group, value and not-empty rules", () => {
    const item = { group: { id: "g_bought", title: "" }, values: { status: "مهتم", tags: "Meta, Instagram", note: "" } };
    expect(matchRule({ kind: "group", values: ["g_bought"] }, item)).toBe(true);
    expect(matchRule({ kind: "values", column: "status", values: ["مهتم"] }, item)).toBe(true);
    expect(matchRule({ kind: "values", column: "tags", values: ["instagram"] }, item)).toBe(true);
    expect(matchRule({ kind: "notEmpty", column: "note" }, item)).toBe(false);
    expect(matchRule({ kind: "none" }, item)).toBe(false);
  });

  it("counts a sale as contacted, and dates the customer in Riyadh time", async () => {
    const b = await linkBoard();
    const item: MondayItem = { id: "3", name: "خالد", created_at: "2026-12-06T22:30:00Z", updated_at: "", group: { id: "g_bought", title: "تم الشراء" }, values: { phone: "0533334444", status: "", amount: "12,500" } };
    expect(itemToCustomer(b, item)).toMatchObject({ row_key: "5098198585:3", contacted: true, sold: true, sale_amount: 12500, date: "2026-12-07", phone: "+966533334444" });
  });
});

describe("runCrmSync", () => {
  it("needs a token", async () => {
    await linkBoard();
    await repo.update("Secrets", (await repo.getAll("Secrets"))[0].id, { is_deleted: true }, "t");
    await expect(runCrmSync({ actor: "a" })).rejects.toThrow("notConfigured");
  });

  it("pulls every page into Customers, read only, and writes nothing when nothing changed", async () => {
    await linkBoard();
    mockMonday();
    const out = await runCrmSync({ actor: "a" });
    expect(out.results[0]).toMatchObject({ status: "success", fetched: 3, inserted: 3 });
    expect(calls.every((c) => c.auth === "eyJhbGciOiJIUzI1NiJ9.monday-token-value" && c.version === "2026-10")).toBe(true);
    expect(calls.every((c) => !/mutation/i.test(c.query))).toBe(true);
    expect(calls[0].variables.cols).toEqual(expect.arrayContaining(["phone", "status", "camp", "amount"]));

    const rows = await repo.getAll("Customers");
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.item_id === "2")).toMatchObject({ phone: "+966551112222", contacted: true, sold: false, campaign_text: "CMP-DEC-01", company_id: companyId });
    expect(rows.find((r) => r.item_id === "3")).toMatchObject({ sold: true, sale_amount: 12500 });

    const again = await runCrmSync({ actor: "a" });
    expect(again.results[0]).toMatchObject({ inserted: 0, updated: 0, unchanged: 3 });
  });

  it("updates a customer whose status changed and hides one deleted in Monday", async () => {
    await linkBoard();
    mockMonday();
    await runCrmSync({ actor: "a" });
    items = [raw("1", "أحمد", "0501234567", "تم التواصل"), items[2]];
    const out = await runCrmSync({ actor: "a" });
    expect(out.results[0]).toMatchObject({ updated: 1, unchanged: 1, removed: 1 });
    const rows = await repo.getAll("Customers");
    expect(rows.map((r) => r.item_id).sort()).toEqual(["1", "3"]);
    expect(rows.find((r) => r.item_id === "1")?.contacted).toBe(true);
  });

  it("keeps a campaign linked by hand when Monday data changes", async () => {
    await linkBoard();
    mockMonday();
    await runCrmSync({ actor: "a" });
    const c = (await repo.getAll("Customers")).find((r) => r.item_id === "2")!;
    await repo.update("Customers", c.id, { campaign_id: "camp1", match_method: "manual" }, "t");
    items[1] = raw("2", "سارة", "+966 55 111 2222", "مهتم");
    await runCrmSync({ actor: "a" });
    expect((await repo.getAll("Customers")).find((r) => r.item_id === "2")).toMatchObject({ campaign_id: "camp1", match_method: "manual" });
  });

  it("records a bad token on the board and does not crash", async () => {
    await linkBoard();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ errors: [{ message: "Not Authenticated", extensions: { code: "UNAUTHORIZED" } }] }, { status: 401 }));
    const out = await runCrmSync({ actor: "a" });
    expect(out.results[0].status).toBe("failed");
    expect(out.results[0].error).toMatch(/^badToken/);
    expect((await repo.getAll("CrmBoards"))[0]).toMatchObject({ last_status: "failed" });
    expect((await repo.getAll("Integrations")).find((i) => i.provider === "monday")).toMatchObject({ running_since: "", last_status: "failed" });
  });
});

describe("CRM page data", () => {
  it("counts customers, contacted and sales, and masks phones for roles without access", async () => {
    await linkBoard();
    mockMonday();
    await runCrmSync({ actor: "a" });
    const sp = { range: "custom", from: "2026-12-01", to: "2026-12-10" };
    const d = await crmPageData(admin, "ar", sp);
    expect(d.totals).toEqual({ customers: 3, contacted: 2, sold: 1, amount: 12500 });
    expect(d.byCompany[0]).toMatchObject({ name: "بشاير", customers: 3, sold: 1 });
    expect(d.list[0].phone).toBe("+966533334444");

    const v = await crmPageData({ ...viewer, company_ids: [companyId] }, "ar", sp);
    expect(v.list.every((c) => /^•••• \d{4}$/.test(c.phone))).toBe(true);
    expect(JSON.stringify(v)).not.toContain("+96650");

    expect((await crmPageData(viewer, "ar", sp)).totals.customers).toBe(0);
    expect((await crmPageData(admin, "ar", { ...sp, state: "notContacted" })).list.map((c) => c.name)).toEqual(["أحمد"]);
    expect((await crmPageData(admin, "ar", { ...sp, q: "1112222" })).list.map((c) => c.name)).toEqual(["سارة"]);
  });
});
