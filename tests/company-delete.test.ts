import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { setBackend } from "@/lib/sheets/client";
import { invalidate } from "@/lib/sheets/cache";
import { initSheets } from "@/lib/sheets/init";
import { MemorySheetBackend } from "@/lib/sheets/memory-backend";
import * as repo from "@/lib/sheets/repository";
import { companyDataCounts, deleteCompanyCascade } from "@/lib/companies/delete";
import { companyToken, saveCompanyToken } from "@/lib/sync/credentials";

beforeEach(async () => {
  setBackend(new MemorySheetBackend(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "del-")), "db.json")));
  invalidate();
  await initSheets(() => {});
  process.env.AUTH_SECRET = "delete-test-secret-".repeat(2);
});

describe("delete company", () => {
  it("removes the company and everything it owns, and nothing of other companies", async () => {
    const a = await repo.insert("Companies", { name_ar: "أ", status: "archived" }, "t");
    const b = await repo.insert("Companies", { name_ar: "ب" }, "t");
    for (const c of [a, b]) {
      const camp = await repo.insert("Campaigns", { company_id: c.id, name: "x" }, "t");
      await repo.insert("DailyResults", { company_id: c.id, campaign_id: camp.id, date: "2026-12-01", spend: 10, row_key: c.id }, "t");
      const cr = await repo.insert("Creatives", { company_id: c.id, title: "c" }, "t");
      await repo.insert("CreativeVersions", { creative_id: cr.id }, "t");
      await repo.insert("Customers", { company_id: c.id, row_key: `1:${c.id}` }, "t");
      await saveCompanyToken("meta", c.id, "EAAB" + "x".repeat(40), "t");
    }
    await repo.insert("Users", { email: "u@x.com", role: "MediaBuyer", company_ids: [a.id, b.id] }, "t");

    expect(await companyDataCounts(a.id)).toMatchObject({ Campaigns: 1, DailyResults: 1, Creatives: 1, Customers: 1, Secrets: 1 });
    await deleteCompanyCascade(a.id, "admin");
    await repo.flushWrites();
    invalidate();

    expect((await repo.getAll("Companies")).map((c) => c.id)).toEqual([b.id]);
    for (const t of ["Campaigns", "DailyResults", "Creatives", "Customers", "CreativeVersions"] as const) expect(await repo.getAll(t)).toHaveLength(1);
    expect(await companyToken("meta", a.id)).toBe("");
    expect(await companyToken("meta", b.id)).not.toBe("");
    const deletedSecret = (await repo.getAll("Secrets", { includeDeleted: true })).find((s) => s.company_id === a.id)!;
    expect(deletedSecret.ciphertext).toBe("");
    expect((await repo.getAll("Users"))[0].company_ids).toEqual([b.id]);
    expect(await companyDataCounts(a.id)).toEqual({});
  });
});

describe("empty companies only", () => {
  it("flags work data but not setup rows", async () => {
    const { blockingData } = await import("@/lib/companies/delete");
    const c = await repo.insert("Companies", { name_ar: "ج", status: "archived" }, "t");
    await repo.insert("AdAccounts", { company_id: c.id, account_name: "a" }, "t");
    await saveCompanyToken("meta", c.id, "EAAB" + "y".repeat(40), "t");
    expect(blockingData(await companyDataCounts(c.id))).toEqual([]);
    await repo.insert("Campaigns", { company_id: c.id, name: "x" }, "t");
    expect(blockingData(await companyDataCounts(c.id))).toEqual(["Campaigns"]);
  });
});
