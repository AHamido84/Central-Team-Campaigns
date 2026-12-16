import type { Campaign } from "@/types/entities";
import { ConnectorError, type Connector, type RemoteCampaign } from "../types";
import { emptyRow, http, memo, num, requireApp, round2, setResults, splitRange } from "./common";

/** TikTok API for Business. Access tokens from the advertiser sign-in don't expire until revoked. */
export const TIKTOK_API_VERSION = "v1.3";
const BASE = `https://business-api.tiktok.com/open_api/${TIKTOK_API_VERSION}`;

type Envelope<T> = { code?: number; message?: string; data?: T };

export function tiktokError(code: number | undefined, message = "", status = 200): ConnectorError {
  const msg = message.slice(0, 200);
  if (code === 40100 || code === 40133 || status === 429 || /too many|rate/i.test(msg)) return new ConnectorError("rateLimit", msg);
  if (code === 40102 || code === 40104 || code === 40105 || /access.?token|expired|invalid token/i.test(msg)) return new ConnectorError("badToken", msg);
  if (code === 40001 || /permission|not authorized|no access|scope/i.test(msg)) return new ConnectorError("noAccess", msg);
  if (/advertiser.*(not exist|invalid)/i.test(msg)) return new ConnectorError("accountNotFound", msg);
  return new ConnectorError("apiError", msg || `code ${code ?? status}`);
}

async function call<T>(token: string, path: string, params: Record<string, unknown> = {}): Promise<T> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  const { status, body } = await http(`${BASE}/${path}?${qs}`, { headers: { "Access-Token": token } });
  const b = (body ?? {}) as Envelope<T>;
  if (status >= 400 || b.code !== 0) throw tiktokError(b.code, b.message, status);
  return b.data as T;
}

const advertiserId = (raw: string) => raw.replace(/\D/g, "");

export function mapTikTokObjective(o?: string): Campaign["objective"] | undefined {
  switch ((o ?? "").toUpperCase()) {
    case "LEAD_GENERATION":
      return "Leads";
    case "WEB_CONVERSIONS":
    case "PRODUCT_SALES":
    case "SHOP_PURCHASES":
    case "CATALOG_SALES":
      return "Sales";
    case "TRAFFIC":
    case "APP_PROMOTION":
    case "APP_INSTALL":
      return "Traffic";
    case "REACH":
    case "RF_REACH":
      return "Awareness";
    case "VIDEO_VIEWS":
    case "ENGAGEMENT":
    case "COMMUNITY_INTERACTION":
      return "Engagement";
    default:
      return undefined;
  }
}

const METRICS = [
  "campaign_id", "campaign_name", "adgroup_id", "adgroup_name", "ad_name",
  "spend", "impressions", "reach", "frequency", "clicks", "conversion",
  "video_play_actions", "video_watched_2s", "video_views_p100", "likes", "comments", "shares",
];

export interface TikTokReportRow {
  dimensions: { ad_id: string; stat_time_day: string };
  metrics: Record<string, string>;
}

export function tiktokRowToImport(r: TikTokReportRow, objective: Campaign["objective"] | undefined, line = 0) {
  const m = r.metrics;
  const row = emptyRow(r.dimensions.stat_time_day.slice(0, 10), line);
  row.campaign_external_id = m.campaign_id ?? "";
  row.campaign_name = m.campaign_name ?? "";
  row.adset_external_id = m.adgroup_id ?? "";
  row.adset_name = m.adgroup_name ?? "";
  row.ad_external_id = r.dimensions.ad_id;
  row.ad_name = m.ad_name ?? "";
  row.spend = round2(num(m.spend));
  row.impressions = num(m.impressions);
  row.reach = num(m.reach);
  row.frequency = num(m.frequency);
  row.clicks = num(m.clicks);
  row.link_clicks = num(m.clicks);
  row.video_views = num(m.video_play_actions);
  row.video_3s_views = num(m.video_watched_2s);
  row.thruplay = num(m.video_views_p100);
  row.engagement = num(m.likes) + num(m.comments) + num(m.shares);
  // "Conversions" are the campaign's optimization event: leads for lead campaigns, purchases for sales.
  const conv = num(m.conversion);
  if (objective === "Leads") row.leads = conv;
  else if (objective === "Sales") row.purchases = conv;
  return setResults(row, objective);
}

export const tiktokConnector: Connector = {
  key: "tiktok",
  label: "TikTok",
  platforms: ["tiktok", "tik tok"],
  auth: "oauth",
  appFields: [{ key: "app_id" }, { key: "secret", secret: true }],
  setupUrl: "https://business-api.tiktok.com/portal/apps",

  authorizeUrl(app, redirectUri, state) {
    requireApp(app, ["app_id"]);
    const qs = new URLSearchParams({ app_id: app.app_id, state, redirect_uri: redirectUri });
    return `https://business-api.tiktok.com/portal/auth?${qs}`;
  },

  async exchangeCode(app, code) {
    requireApp(app, ["app_id", "secret"]);
    const { status, body } = await http(`${BASE}/oauth2/access_token/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: app.app_id, secret: app.secret, auth_code: code }),
    });
    const b = (body ?? {}) as Envelope<{ access_token?: string }>;
    if (status >= 400 || b.code !== 0 || !b.data?.access_token) throw tiktokError(b.code, b.message, status);
    return b.data.access_token;
  },

  async testConnection({ token, app }) {
    requireApp(app, ["app_id", "secret"]);
    const [user, adv] = await Promise.all([
      call<{ display_name?: string; email?: string }>(token, "user/info/").catch(() => ({ display_name: "", email: "" })),
      call<{ list: { advertiser_id: string; advertiser_name: string }[] }>(token, "oauth2/advertiser/get/", { app_id: app.app_id, secret: app.secret }),
    ]);
    const ids = adv.list.map((a) => a.advertiser_id);
    const info = ids.length
      ? await call<{ list: { advertiser_id: string; name: string; currency: string; timezone: string }[] }>(token, "advertiser/info/", { advertiser_ids: ids.slice(0, 100), fields: ["advertiser_id", "name", "currency", "timezone"] }).catch(() => ({ list: [] }))
      : { list: [] };
    return {
      name: user.display_name || user.email || "TikTok",
      accounts: adv.list.map((a) => {
        const i = info.list.find((x) => x.advertiser_id === a.advertiser_id);
        return { id: a.advertiser_id, name: i?.name ?? a.advertiser_name, currency: i?.currency ?? "", timezone: i?.timezone ?? "" };
      }),
    };
  },

  async listCampaigns({ token }, accountId) {
    const id = advertiserId(accountId);
    if (!id) throw new ConnectorError("accountNotFound");
    const out: RemoteCampaign[] = [];
    for (let page = 1; page <= 50; page++) {
      const d = await call<{ list: { campaign_id: string; campaign_name: string; objective_type?: string; operation_status?: string; secondary_status?: string; budget?: number; budget_mode?: string }[]; page_info?: { total_page?: number } }>(
        token,
        "campaign/get/",
        { advertiser_id: id, page, page_size: 1000, fields: ["campaign_id", "campaign_name", "objective_type", "operation_status", "secondary_status", "budget", "budget_mode"] },
      );
      for (const c of d.list) {
        const budget = num(c.budget);
        out.push({
          externalId: String(c.campaign_id),
          name: c.campaign_name,
          objective: mapTikTokObjective(c.objective_type),
          status: c.secondary_status === "CAMPAIGN_STATUS_DELETE" ? "ended" : c.operation_status === "ENABLE" ? "active" : c.operation_status === "DISABLE" ? "paused" : undefined,
          budgetType: c.budget_mode === "BUDGET_MODE_DAY" ? "daily" : c.budget_mode === "BUDGET_MODE_TOTAL" ? "lifetime" : undefined,
          budget: budget > 0 ? budget : undefined,
        });
      }
      if (page >= (d.page_info?.total_page ?? 1)) break;
    }
    return out;
  },

  async fetchDaily(ctx, accountId, range) {
    const id = advertiserId(accountId);
    if (!id) throw new ConnectorError("accountNotFound");
    const campaigns = await memo(ctx, `tiktok:campaigns:${id}`, () => tiktokConnector.listCampaigns(ctx, accountId));
    const objectives = new Map(campaigns.map((c) => [c.externalId, c.objective]));
    const rows: TikTokReportRow[] = [];
    for (const part of splitRange(range, 30)) {
      for (let page = 1; page <= 200; page++) {
        const d = await call<{ list: TikTokReportRow[]; page_info?: { total_page?: number } }>(ctx.token, "report/integrated/get/", {
          advertiser_id: id,
          report_type: "BASIC",
          data_level: "AUCTION_AD",
          dimensions: ["ad_id", "stat_time_day"],
          metrics: METRICS,
          start_date: part.since,
          end_date: part.until,
          page,
          page_size: 1000,
        });
        rows.push(...d.list);
        if (page >= (d.page_info?.total_page ?? 1)) break;
      }
    }
    return rows.filter((r) => num(r.metrics.spend) || num(r.metrics.impressions)).map((r, i) => tiktokRowToImport(r, objectives.get(r.metrics.campaign_id), i + 1));
  },
};
