import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setBackend } from "@/lib/sheets/client";
import { invalidate } from "@/lib/sheets/cache";
import { initSheets } from "@/lib/sheets/init";
import { MemorySheetBackend } from "@/lib/sheets/memory-backend";
import * as repo from "@/lib/sheets/repository";
import { commitImport } from "@/lib/import/service";
import { detectMapping } from "@/lib/import/transform";
import { metaAdapter } from "@/lib/import/adapters/meta";
import { insightToRow, metaConnector, metaError, normalizeAccountId, type MetaInsight } from "@/lib/sync/connectors/meta";
import { chunkRange, runSync, validateRange } from "@/lib/sync/service";
import { companyToken, removeCompanyToken, saveCompanyToken, tokenStatuses } from "@/lib/sync/credentials";
import { decryptSecret, encryptSecret, maskSecret } from "@/lib/crypto/secrets";
import type { AuthUser } from "@/lib/auth/permissions";

const admin: AuthUser = { id: "u", email: "admin@x.com", name: "A", role: "Admin", company_ids: ["*"] };
let companyId = "";
let platformId = "";
let accountId = "";

function insight(over: Partial<MetaInsight> = {}): MetaInsight {
  return {
    date_start: "2026-12-01",
    campaign_id: "c1",
    campaign_name: "Lead Gen Dec",
    adset_id: "s1",
    adset_name: "KSA Men",
    ad_id: "a1",
    ad_name: "Ad 09",
    objective: "OUTCOME_LEADS",
    spend: "100.50",
    impressions: "10000",
    reach: "8000",
    frequency: "1.25",
    clicks: "300",
    inline_link_clicks: "200",
    actions: [
      { action_type: "lead", value: "7" },
      { action_type: "onsite_conversion.lead_grouped", value: "7" },
      { action_type: "post_engagement", value: "450" },
      { action_type: "video_view", value: "900" },
    ],
    ...over,
  };
}

let insights: MetaInsight[] = [];
const TOKEN = "EAAB" + "z".repeat(60) + "1234";

beforeEach(async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ads-sync-")), "db.json");
  setBackend(new MemorySheetBackend(file));
  invalidate();
  await initSheets(() => {});
  const [p] = await repo.bulkInsert("Platforms", [{ name: "Meta", is_active: true }], "t");
  platformId = p.id;
  companyId = (await repo.insert("Companies", { name_ar: "ش", currency: "SAR" }, "t")).id;
  accountId = (await repo.insert("AdAccounts", { company_id: companyId, platform_id: platformId, account_name: "Main", external_account_id: "act_123", sync_enabled: true }, "t")).id;
  insights = [insight(), insight({ date_start: "2026-12-02", spend: "80" })];
  process.env.AUTH_SECRET = "test-secret-".repeat(4);
  await saveCompanyToken("meta", companyId, TOKEN, "admin@x.com");
  vi.spyOn(metaConnector, "listCampaigns").mockImplementation(async () => [
    { externalId: "c1", name: "Lead Gen Dec", objective: "Leads", status: "paused", budgetType: "daily", budget: 250, startDate: "2026-11-30" },
  ]);
  vi.spyOn(metaConnector, "fetchDaily").mockImplementation(async (_token, _id, r) => insights.filter((i) => i.date_start >= r.since && i.date_start <= r.until).map((i) => insightToRow(i)));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const range = { since: "2026-12-01", until: "2026-12-07" };

describe("Meta insights mapping", () => {
  it("maps a leads row the way Ads Manager shows it", () => {
    const r = insightToRow(insight());
    expect(r).toMatchObject({ date: "2026-12-01", campaign_external_id: "c1", ad_external_id: "a1", spend: 100.5, link_clicks: 200, leads: 7, results: 7, result_type: "lead", engagement: 450, video_3s_views: 900 });
  });

  it("uses messages as results for engagement campaigns that start conversations", () => {
    const r = insightToRow(insight({ objective: "OUTCOME_ENGAGEMENT", actions: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "12" }] }));
    expect(r).toMatchObject({ messages: 12, results: 12, result_type: "messaging_conversation_started" });
  });

  it("reads purchase value for sales campaigns", () => {
    const r = insightToRow(insight({ objective: "OUTCOME_SALES", actions: [{ action_type: "omni_purchase", value: "3" }], action_values: [{ action_type: "omni_purchase", value: "1500.456" }] }));
    expect(r).toMatchObject({ purchases: 3, results: 3, purchase_value: 1500.46 });
  });

  it("normalizes account ids and Meta errors", () => {
    expect(normalizeAccountId("123")).toBe("act_123");
    expect(normalizeAccountId("act_123")).toBe("act_123");
    expect(normalizeAccountId("https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=987&x=1")).toBe("act_987");
    expect(metaError({ code: 190, message: "expired" }, 400).key).toBe("badToken");
    expect(metaError({ code: 17 }, 400).key).toBe("rateLimit");
    expect(metaError({ code: 200 }, 403).key).toBe("noAccess");
  });

  it("splits long periods into chunks and validates ranges", () => {
    expect(chunkRange({ since: "2026-01-01", until: "2026-01-31" }, 15)).toEqual([
      { since: "2026-01-01", until: "2026-01-15" },
      { since: "2026-01-16", until: "2026-01-30" },
      { since: "2026-01-31", until: "2026-01-31" },
    ]);
    expect(validateRange({ since: "2026-02-01", until: "2026-01-01" })).toBe("badRange");
    expect(validateRange({ since: "2020-01-01", until: "2021-12-31" })).toBe("rangeTooLong");
  });
});

describe("runSync", () => {
  it("creates the campaign from Meta details and writes daily rows", async () => {
    const out = await runSync({ trigger: "manual", actor: "admin@x.com", range });
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({ status: "success", fetched: 2, inserted: 2, updated: 0, campaignsCreated: 1 });
    const [c] = await repo.getAll("Campaigns");
    expect(c).toMatchObject({ name: "Lead Gen Dec", external_campaign_id: "c1", objective: "Leads", status: "paused", budget: 250, ad_account_id: accountId });
    const rows = await repo.getAll("DailyResults");
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.source === "api")).toBe(true);
    expect((await repo.getAll("ImportBatches"))[0].file_name).toBe("Meta API · Main");
    expect(await repo.getAll("SyncRuns")).toHaveLength(1);
    expect((await repo.getAll("Integrations"))[0]).toMatchObject({ provider: "meta", last_status: "success", running_since: "" });
  });

  it("a scheduled run with no changes writes nothing; a changed number updates one row", async () => {
    await runSync({ trigger: "manual", actor: "a", range });
    const again = await runSync({ trigger: "schedule", actor: "schedule", range });
    expect(again.results[0]).toMatchObject({ inserted: 0, updated: 0, unchanged: 2 });
    expect(await repo.getAll("ImportBatches")).toHaveLength(1);
    expect(await repo.getAll("SyncRuns")).toHaveLength(1);

    insights[1] = insight({ date_start: "2026-12-02", spend: "95", actions: [{ action_type: "lead", value: "9" }] });
    const third = await runSync({ trigger: "schedule", actor: "schedule", range });
    expect(third.results[0]).toMatchObject({ inserted: 0, updated: 1, unchanged: 1 });
    const r = (await repo.getAll("DailyResults")).find((x) => x.date === "2026-12-02")!;
    expect(r).toMatchObject({ spend: 95, leads: 9 });
    expect(await repo.getAll("DailyResults")).toHaveLength(2);
    expect(await repo.getAll("SyncRuns")).toHaveLength(2);
  });

  it("updates rows from an earlier file import instead of duplicating them, and fills the campaign id", async () => {
    const headers = ["Campaign name", "Ad set name", "Ad name", "Day", "Amount spent (SAR)", "Leads"];
    await commitImport(
      { companyId, platformId, fileName: "meta.csv", headers, rows: [["Lead Gen Dec", "KSA Men", "Ad 09", "2026-12-01", "90", "5"]], mapping: detectMapping(headers, metaAdapter), resolutions: {}, saveMapping: false },
      admin,
    );
    expect((await repo.getAll("Campaigns"))[0].external_campaign_id).toBe("");
    const out = await runSync({ trigger: "manual", actor: "a", range });
    expect(out.results[0]).toMatchObject({ inserted: 1, updated: 1, campaignsCreated: 0 });
    expect(await repo.getAll("Campaigns")).toHaveLength(1);
    expect((await repo.getAll("Campaigns"))[0]).toMatchObject({ external_campaign_id: "c1", status: "paused" });
    expect(await repo.getAll("DailyResults")).toHaveLength(2);
    expect((await repo.getAll("AdSets")).length).toBe(1);
  });

  it("skips accounts with sync off, and never runs twice at the same time", async () => {
    await repo.update("AdAccounts", accountId, { sync_enabled: false }, "t");
    expect((await runSync({ trigger: "schedule", actor: "s", range })).results).toHaveLength(0);
    await repo.update("AdAccounts", accountId, { sync_enabled: true }, "t");
    await repo.insert("Integrations", { provider: "meta", running_since: new Date().toISOString() }, "t");
    const out = await runSync({ trigger: "schedule", actor: "s", range });
    expect(out.busy).toEqual(["meta"]);
    expect(out.results).toHaveLength(0);
  });

  it("records a failure with the Meta error key and keeps going", async () => {
    vi.spyOn(metaConnector, "fetchDaily").mockRejectedValue(metaError({ code: 190, message: "Session has expired" }, 400));
    const out = await runSync({ trigger: "schedule", actor: "s", range });
    expect(out.results[0]).toMatchObject({ status: "failed" });
    expect(out.results[0].error).toMatch(/^badToken/);
    const [run] = await repo.getAll("SyncRuns");
    expect(run.status).toBe("failed");
    expect((await repo.getAll("Integrations"))[0]).toMatchObject({ last_status: "failed", running_since: "" });
  });

  it("uses each company's own token, and a company without one fails without stopping the others", async () => {
    const other = (await repo.insert("Companies", { name_ar: "ب", currency: "SAR" }, "t")).id;
    await repo.insert("AdAccounts", { company_id: other, platform_id: platformId, account_name: "Other", external_account_id: "act_999", sync_enabled: true }, "t");
    const seen: string[] = [];
    vi.spyOn(metaConnector, "fetchDaily").mockImplementation(async (token, id) => {
      seen.push(`${id}:${token.token.slice(-4)}`);
      return [];
    });
    const out = await runSync({ trigger: "schedule", actor: "s", range });
    expect(seen).toEqual(["act_123:1234"]);
    const failed = out.results.find((r) => r.accountName === "Other")!;
    expect(failed).toMatchObject({ status: "failed" });
    expect(failed.error).toMatch(/^notConfigured/);
    expect(out.results.find((r) => r.accountName === "Main")).toMatchObject({ status: "success" });
  });
});

describe("company tokens", () => {
  it("encrypts with AES-GCM and never stores the plain token", async () => {
    const enc = encryptSecret("hello-token-value");
    expect(enc.startsWith("v1:")).toBe(true);
    expect(enc).not.toContain("hello");
    expect(decryptSecret(enc)).toBe("hello-token-value");
    expect(decryptSecret(enc.slice(0, -2) + "xx")).toBe("");
    expect(maskSecret("abcdefgh1234")).toMatch(/1234$/);

    const [row] = await repo.getAll("Secrets");
    expect(row.ciphertext).not.toContain(TOKEN.slice(4, 20));
    expect(await companyToken("meta", companyId)).toBe(TOKEN);
    const [st] = await tokenStatuses("meta");
    expect(st).toMatchObject({ company_id: companyId, readable: true, updated_by: "admin@x.com" });
    expect(JSON.stringify(st)).not.toContain(TOKEN);
  });

  it("can't read tokens after the key changes, and removing one stops the sync", async () => {
    process.env.AUTH_SECRET = "another-secret-".repeat(3);
    expect((await tokenStatuses("meta"))[0].readable).toBe(false);
    expect(await companyToken("meta", companyId)).toBe("");
    process.env.AUTH_SECRET = "test-secret-".repeat(4);
    await removeCompanyToken("meta", companyId, "admin@x.com");
    expect(await tokenStatuses("meta")).toHaveLength(0);
    const out = await runSync({ trigger: "manual", actor: "a", range });
    expect(out.results[0].error).toMatch(/^notConfigured/);
  });
});
