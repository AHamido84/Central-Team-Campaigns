import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { setBackend } from "@/lib/sheets/client";
import { invalidate } from "@/lib/sheets/cache";
import { initSheets } from "@/lib/sheets/init";
import { MemorySheetBackend } from "@/lib/sheets/memory-backend";
import { tiktokRowToImport } from "@/lib/sync/connectors/tiktok";
import { snapStatsToRow } from "@/lib/sync/connectors/snapchat";
import { googleRowToImport } from "@/lib/sync/connectors/google-ads";
import { linkedinRowToImport } from "@/lib/sync/connectors/linkedin";
import { oauth1Header } from "@/lib/sync/connectors/x";
import { memo, parseOAuth, requireApp, splitRange, tzOffset } from "@/lib/sync/connectors/common";
import { connectorFor } from "@/lib/sync/registry";
import { newState, readState } from "@/lib/sync/oauth";
import { appCredentialStatus, appCredentials, connContext, companyToken, saveAppCredentials, saveCompanyToken } from "@/lib/sync/credentials";
import { ConnectorError } from "@/lib/sync/types";

describe("platform mapping", () => {
  it("TikTok: conversions count as leads on lead campaigns", () => {
    const r = tiktokRowToImport(
      { dimensions: { ad_id: "a1", stat_time_day: "2026-12-01 00:00:00" }, metrics: { campaign_id: "c1", campaign_name: "C", adgroup_id: "g1", adgroup_name: "G", ad_name: "A", spend: "120.456", impressions: "1000", clicks: "50", conversion: "7" } },
      "Leads",
    );
    expect(r).toMatchObject({ date: "2026-12-01", campaign_external_id: "c1", ad_external_id: "a1", spend: 120.46, impressions: 1000, leads: 7, results: 7, result_type: "lead" });
  });

  it("Snapchat: money arrives in micros", () => {
    const r = snapStatsToRow("2026-12-02", { spend: 55_500_000, impressions: 900, swipes: 30, conversion_sign_ups: 4 }, {
      campaign: { id: "c", name: "Snap", objective: "LEAD_GENERATION" } as never, squadId: "s", squadName: "S", adId: "a", adName: "A",
    });
    expect(r.spend).toBe(55.5);
    expect(r.clicks).toBe(30);
  });

  it("Google Ads: campaign rows, conversions as results, video counts impressions", () => {
    const search = googleRowToImport({ campaign: { id: "9", name: "Search", advertisingChannelType: "SEARCH" }, segments: { date: "2026-12-03" }, metrics: { costMicros: "12340000", impressions: "500", clicks: "40", conversions: 3.5 } });
    expect(search).toMatchObject({ campaign_external_id: "9", spend: 12.34, results: 3.5, result_type: "conversion" });
    const video = googleRowToImport({ campaign: { id: "8", name: "YT", advertisingChannelType: "VIDEO" }, segments: { date: "2026-12-03" }, metrics: { impressions: "8000" } });
    expect(video).toMatchObject({ results: 8000, result_type: "impressions" });
  });

  it("LinkedIn: builds the date and counts lead form leads", () => {
    const r = linkedinRowToImport({ dateRange: { start: { year: 2026, month: 12, day: 4 } }, costInLocalCurrency: "99.999", impressions: 10, clicks: 2, oneClickLeads: 1 }, { id: "77", name: "LI", objective: "Leads" });
    expect(r).toMatchObject({ date: "2026-12-04", spend: 100, leads: 1, results: 1, result_type: "lead" });
  });

  it("picks the connector from the platform name", () => {
    expect(connectorFor("TikTok")?.key).toBe("tiktok");
    expect(connectorFor("YouTube")?.key).toBe("google");
    expect(connectorFor("Twitter")?.key).toBe("x");
    expect(connectorFor("LinkedIn")?.key).toBe("linkedin");
    expect(connectorFor("Snapchat")?.key).toBe("snapchat");
  });
});

describe("helpers", () => {
  it("signs X requests per RFC 5849 (Twitter's documented example)", () => {
    const h = oauth1Header(
      "POST",
      "https://api.twitter.com/1.1/statuses/update.json",
      { include_entities: "true", status: "Hello Ladies + Gentlemen, a signed OAuth request!" },
      { consumer_key: "xvz1evFS4wEEPTGEFPHBog", consumer_secret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw", token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb", token_secret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE" },
      "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg",
      "1318622958",
    );
    expect(h).toContain('oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"');
  });

  it("splits ranges into platform-sized pieces", () => {
    expect(splitRange({ since: "2026-12-01", until: "2026-12-16" }, 7)).toEqual([
      { since: "2026-12-01", until: "2026-12-07" },
      { since: "2026-12-08", until: "2026-12-14" },
      { since: "2026-12-15", until: "2026-12-16" },
    ]);
  });

  it("knows Riyadh's offset", () => {
    expect(tzOffset("Asia/Riyadh", "2026-12-01")).toBe("+03:00");
  });

  it("asks for app keys and reconnects on a broken token", () => {
    expect(() => requireApp({ app_id: "x" }, ["app_id", "secret"])).toThrow(ConnectorError);
    expect(() => parseOAuth("not json")).toThrow(ConnectorError);
  });

  it("memo runs a lookup once per sync run", async () => {
    const ctx = {};
    let calls = 0;
    const fn = async () => ++calls;
    await Promise.all([memo(ctx, "k", fn), memo(ctx, "k", fn)]);
    expect(calls).toBe(1);
  });

  it("accepts only the state it issued, for the same platform", () => {
    const { nonce, cookie } = newState("tiktok", "co1");
    expect(readState(cookie, nonce, "tiktok")).toEqual({ companyId: "co1" });
    expect(readState(cookie, nonce, "snapchat")).toBeNull();
    expect(readState(cookie, nonce + "x", "tiktok")).toBeNull();
    expect(readState(undefined, nonce, "tiktok")).toBeNull();
  });
});

describe("app keys and refreshed tokens", () => {
  beforeEach(async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ads-conn-")), "db.json");
    setBackend(new MemorySheetBackend(file));
    invalidate();
    await initSheets(() => {});
    process.env.AUTH_SECRET = "test-secret-".repeat(4);
  });

  it("keeps saved keys when a field is left empty, and shows them masked", async () => {
    await saveAppCredentials("tiktok", { app_id: "app-1234", secret: "s3cret-9876" }, "admin");
    await saveAppCredentials("tiktok", { app_id: "app-5678", secret: "" }, "admin");
    expect(await appCredentials("tiktok")).toEqual({ app_id: "app-5678", secret: "s3cret-9876" });
    const status = await appCredentialStatus("tiktok");
    expect(status.secret).not.toContain("s3cret");
    expect(status.secret).toContain("9876");
  });

  it("saves a refreshed token back encrypted", async () => {
    await saveCompanyToken("snapchat", "co1", '{"access_token":"old"}', "admin");
    const ctx = await connContext("snapchat", "co1");
    await ctx.save('{"access_token":"new"}');
    expect(await companyToken("snapchat", "co1")).toBe('{"access_token":"new"}');
  });
});
