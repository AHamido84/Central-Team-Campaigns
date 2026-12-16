import type { Campaign } from "@/types/entities";
import { ConnectorError, type ConnContext, type Connector, type FetchRange, type RemoteCampaign } from "../types";
import { emptyRow, http, memo, num, oauthToken, parseOAuth, requireApp, round2, setResults, splitRange, statusError } from "./common";

/** LinkedIn Marketing API (versioned REST). Needs an app approved for the Advertising API. */
export const LINKEDIN_API_VERSION = process.env.LINKEDIN_API_VERSION || "202605";
const BASE = "https://api.linkedin.com/rest";
const AUTH = "https://www.linkedin.com/oauth/v2";

export function linkedinError(status: number, body: unknown): ConnectorError {
  const b = (body ?? {}) as { message?: string; serviceErrorCode?: number; code?: string };
  const msg = `${b.code ?? ""} ${b.message ?? ""}`.trim();
  if (status === 426 || /version/i.test(msg) && status === 400) return new ConnectorError("apiError", `version ${LINKEDIN_API_VERSION}: ${msg}`);
  if (status === 401) return new ConnectorError("badToken", msg);
  if (status === 403) return new ConnectorError("noAccess", msg);
  if (status === 429) return new ConnectorError("rateLimit", msg);
  return statusError(status, msg);
}

async function accessToken(ctx: ConnContext): Promise<string> {
  return memo(ctx, "li:access", async () => {
    const t = parseOAuth(ctx.token);
    if (!t.expires_at || t.expires_at > Date.now() + 3600_000) return t.access_token;
    // Tokens last 60 days. Refresh tokens exist only for some apps; otherwise the Admin connects again.
    if (!t.refresh_token) throw new ConnectorError("badToken", "expired, connect again");
    requireApp(ctx.app, ["client_id", "client_secret"]);
    const next = await oauthToken(`${AUTH}/accessToken`, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: ctx.app.client_id, client_secret: ctx.app.client_secret });
    await ctx.save?.(JSON.stringify({ ...t, ...next, refresh_token: next.refresh_token || t.refresh_token }));
    return next.access_token;
  });
}

/** `query` is appended as written: Rest.li 2.0 wants raw ( ) : , in some parameters. */
async function get<T>(ctx: ConnContext, path: string, query = ""): Promise<T> {
  const { status, body } = await http(`${BASE}/${path}${query ? `?${query}` : ""}`, {
    headers: { Authorization: `Bearer ${await accessToken(ctx)}`, "LinkedIn-Version": LINKEDIN_API_VERSION, "X-Restli-Protocol-Version": "2.0.0" },
  });
  if (status >= 400) throw linkedinError(status, body);
  return body as T;
}

const accountId = (raw: string) => raw.replace(/\D/g, "");
const urn = (id: string) => encodeURIComponent(`urn:li:sponsoredAccount:${id}`);
const restliDate = (d: string) => {
  const [y, m, day] = d.split("-").map(Number);
  return `(year:${y},month:${m},day:${day})`;
};

export function mapLinkedInObjective(o?: string): Campaign["objective"] | undefined {
  switch ((o ?? "").toUpperCase()) {
    case "LEAD_GENERATION":
      return "Leads";
    case "WEBSITE_CONVERSION":
      return "Sales";
    case "WEBSITE_VISIT":
    case "WEBSITE_TRAFFIC":
      return "Traffic";
    case "BRAND_AWARENESS":
      return "Awareness";
    case "ENGAGEMENT":
    case "VIDEO_VIEW":
    case "TALENT_LEADS":
      return "Engagement";
    default:
      return undefined;
  }
}

interface LiCampaign {
  id: number;
  name: string;
  status?: string;
  objectiveType?: string;
  dailyBudget?: { amount?: string };
  totalBudget?: { amount?: string };
  runSchedule?: { start?: number; end?: number };
}

export interface LiAnalytics {
  dateRange: { start: { year: number; month: number; day: number } };
  pivotValues?: string[];
  costInLocalCurrency?: string;
  impressions?: number;
  clicks?: number;
  landingPageClicks?: number;
  oneClickLeads?: number;
  externalWebsiteConversions?: number;
  videoViews?: number;
  totalEngagements?: number;
}

export function linkedinRowToImport(a: LiAnalytics, campaign: { id: string; name: string; objective?: Campaign["objective"] }, line = 0) {
  const s = a.dateRange.start;
  const r = emptyRow(`${s.year}-${String(s.month).padStart(2, "0")}-${String(s.day).padStart(2, "0")}`, line);
  r.campaign_external_id = campaign.id;
  r.campaign_name = campaign.name;
  r.spend = round2(num(a.costInLocalCurrency));
  r.impressions = num(a.impressions);
  r.clicks = num(a.clicks);
  r.link_clicks = num(a.landingPageClicks);
  r.leads = num(a.oneClickLeads);
  r.purchases = num(a.externalWebsiteConversions);
  r.video_views = num(a.videoViews);
  r.engagement = num(a.totalEngagements);
  return setResults(r, campaign.objective);
}

export const linkedinConnector: Connector = {
  key: "linkedin",
  label: "LinkedIn",
  platforms: ["linkedin", "linkedin ads"],
  auth: "oauth",
  appFields: [{ key: "client_id" }, { key: "client_secret", secret: true }],
  setupUrl: "https://www.linkedin.com/developers/apps",

  authorizeUrl(app, redirectUri, state) {
    requireApp(app, ["client_id"]);
    const qs = new URLSearchParams({ response_type: "code", client_id: app.client_id, redirect_uri: redirectUri, state, scope: "r_ads r_ads_reporting" });
    return `${AUTH}/authorization?${qs}`;
  },

  async exchangeCode(app, code, redirectUri) {
    requireApp(app, ["client_id", "client_secret"]);
    return JSON.stringify(await oauthToken(`${AUTH}/accessToken`, { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: app.client_id, client_secret: app.client_secret }));
  },

  async testConnection(ctx) {
    const users = await get<{ elements?: { account: string }[] }>(ctx, "adAccountUsers", "q=authenticatedUser&count=100");
    const accounts = [];
    for (const u of (users.elements ?? []).slice(0, 50)) {
      const id = accountId(u.account);
      const a = await get<{ id: number; name: string; currency?: string }>(ctx, `adAccounts/${id}`).catch(() => ({ id: Number(id), name: id, currency: "" }));
      accounts.push({ id: String(a.id), name: a.name, currency: a.currency ?? "", timezone: "" });
    }
    return { name: "LinkedIn", accounts };
  },

  async listCampaigns(ctx, raw) {
    const id = accountId(raw);
    if (!id) throw new ConnectorError("accountNotFound");
    const camps = await memo(ctx, `li:campaigns:${id}`, async () => {
      const out: LiCampaign[] = [];
      let token = "";
      for (let i = 0; i < 20; i++) {
        const b = await get<{ elements?: LiCampaign[]; metadata?: { nextPageToken?: string } }>(ctx, `adAccounts/${id}/adCampaigns`, `q=search&pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
        out.push(...(b.elements ?? []));
        token = b.metadata?.nextPageToken ?? "";
        if (!token) break;
      }
      return out;
    });
    return camps.map((c): RemoteCampaign => {
      const daily = num(c.dailyBudget?.amount);
      const total = num(c.totalBudget?.amount);
      const s = (c.status ?? "").toUpperCase();
      return {
        externalId: String(c.id),
        name: c.name,
        objective: mapLinkedInObjective(c.objectiveType),
        status: s === "ACTIVE" ? "active" : s === "PAUSED" ? "paused" : s === "COMPLETED" || s === "ARCHIVED" || s === "CANCELED" ? "ended" : undefined,
        budgetType: daily ? "daily" : total ? "lifetime" : undefined,
        budget: daily || total || undefined,
        startDate: c.runSchedule?.start ? new Date(c.runSchedule.start).toISOString().slice(0, 10) : undefined,
        endDate: c.runSchedule?.end ? new Date(c.runSchedule.end).toISOString().slice(0, 10) : undefined,
      };
    });
  },

  async fetchDaily(ctx, raw, range: FetchRange) {
    const id = accountId(raw);
    if (!id) throw new ConnectorError("accountNotFound");
    const campaigns = new Map((await linkedinConnector.listCampaigns(ctx, raw)).map((c) => [c.externalId, c]));
    const fields = "dateRange,pivotValues,costInLocalCurrency,impressions,clicks,landingPageClicks,oneClickLeads,externalWebsiteConversions,videoViews,totalEngagements";
    const rows = [];
    let line = 0;
    for (const part of splitRange(range, 30)) {
      const q = `q=analytics&pivot=CAMPAIGN&timeGranularity=DAILY&dateRange=(start:${restliDate(part.since)},end:${restliDate(part.until)})&accounts=List(${urn(id)})&fields=${fields}`;
      const b = await get<{ elements?: LiAnalytics[] }>(ctx, "adAnalytics", q);
      for (const a of b.elements ?? []) {
        if (!num(a.costInLocalCurrency) && !num(a.impressions)) continue;
        const cid = accountId(a.pivotValues?.[0] ?? "");
        const c = campaigns.get(cid);
        rows.push(linkedinRowToImport(a, { id: cid, name: c?.name ?? cid, objective: c?.objective }, ++line));
      }
    }
    return rows;
  },
};
