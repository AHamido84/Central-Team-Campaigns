import { addDays } from "@/lib/dates";
import type { Campaign } from "@/types/entities";
import { ConnectorError, type ConnContext, type Connector, type FetchRange, type RemoteCampaign } from "../types";
import { emptyRow, http, memo, num, oauthToken, parseOAuth, requireApp, round2, setResults, splitRange, statusError, tzOffset } from "./common";

/** Snap Marketing API. Access tokens last 30 minutes, so each run refreshes with the saved refresh token. */
const BASE = "https://adsapi.snapchat.com/v1";
const AUTH = "https://accounts.snapchat.com/login/oauth2";
const MICRO = 1_000_000;

export function snapError(status: number, body: unknown): ConnectorError {
  const b = (body ?? {}) as { request_status?: string; debug_message?: string; display_message?: string; error_code?: string };
  const msg = `${b.error_code ?? ""} ${b.debug_message ?? b.display_message ?? ""}`.trim();
  if (status === 401) return new ConnectorError("badToken", msg);
  if (status === 403) return new ConnectorError("noAccess", msg);
  if (status === 404) return new ConnectorError("accountNotFound", msg);
  if (status === 429) return new ConnectorError("rateLimit", msg);
  return statusError(status, msg);
}

/** A fresh access token; saves the token set back when it changed. */
async function accessToken(ctx: ConnContext): Promise<string> {
  return memo(ctx, "snap:access", async () => {
    const t = parseOAuth(ctx.token);
    if (t.expires_at > Date.now() + 60_000) return t.access_token;
    requireApp(ctx.app, ["client_id", "client_secret"]);
    if (!t.refresh_token) throw new ConnectorError("badToken", "reconnect");
    const next = await oauthToken(`${AUTH}/access_token`, { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: ctx.app.client_id, client_secret: ctx.app.client_secret });
    await ctx.save?.(JSON.stringify({ ...t, ...next, refresh_token: next.refresh_token || t.refresh_token }));
    return next.access_token;
  });
}

async function get<T>(ctx: ConnContext, pathOrUrl: string, params: Record<string, string> = {}): Promise<T> {
  const token = await accessToken(ctx);
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${BASE}/${pathOrUrl}${Object.keys(params).length ? `?${new URLSearchParams(params)}` : ""}`;
  const { status, body } = await http(url, { headers: { Authorization: `Bearer ${token}` } });
  if (status >= 400 || (body as { request_status?: string })?.request_status === "ERROR") throw snapError(status, body);
  return body as T;
}

/** Follows paging.next_link and unwraps { items: [{ item: {...} }] }. */
async function list<T>(ctx: ConnContext, path: string, key: string, inner: string, params: Record<string, string> = {}): Promise<T[]> {
  const out: T[] = [];
  let url: string | null = `${BASE}/${path}?${new URLSearchParams({ limit: "1000", ...params })}`;
  for (let i = 0; url && i < 50; i++) {
    const b: Record<string, unknown> & { paging?: { next_link?: string } } = await get(ctx, url);
    for (const x of (b[key] as Record<string, T>[] | undefined) ?? []) if (x[inner]) out.push(x[inner]);
    url = b.paging?.next_link ?? null;
  }
  return out;
}

const accountId = (raw: string) => raw.trim().match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? "";

export function mapSnapObjective(o?: string): Campaign["objective"] | undefined {
  const s = (o ?? "").toUpperCase();
  if (s.includes("LEAD")) return "Leads";
  if (s.includes("SALES") || s.includes("PIXEL") || s.includes("WEB_CONVERSION") || s.includes("CATALOG")) return "Sales";
  if (s.includes("TRAFFIC") || s.includes("APP")) return "Traffic";
  if (s.includes("ENGAGEMENT") || s.includes("VIDEO")) return "Engagement";
  if (s.includes("AWARENESS") || s.includes("BRAND")) return "Awareness";
  return undefined;
}

interface SnapCampaign {
  id: string;
  name: string;
  status?: string;
  objective?: string;
  objective_v2_properties?: { objective_v2_type?: string };
  daily_budget_micro?: number;
  lifetime_spend_cap_micro?: number;
  start_time?: string;
  end_time?: string;
}

export interface SnapStats {
  impressions?: number;
  swipes?: number;
  spend?: number;
  video_views?: number;
  conversion_purchases?: number;
  conversion_purchases_value?: number;
  conversion_sign_ups?: number;
}

/** One ad, one day of Snap stats → import row. Money arrives in micro units. */
export function snapStatsToRow(date: string, s: SnapStats, names: { campaign: SnapCampaign; squadId: string; squadName: string; adId: string; adName: string }, line = 0) {
  const objective = mapSnapObjective(names.campaign.objective_v2_properties?.objective_v2_type ?? names.campaign.objective);
  const r = emptyRow(date, line);
  r.campaign_external_id = names.campaign.id;
  r.campaign_name = names.campaign.name;
  r.adset_external_id = names.squadId;
  r.adset_name = names.squadName;
  r.ad_external_id = names.adId;
  r.ad_name = names.adName;
  r.spend = round2(num(s.spend) / MICRO);
  r.impressions = num(s.impressions);
  r.clicks = num(s.swipes);
  r.link_clicks = num(s.swipes);
  r.video_views = num(s.video_views);
  r.purchases = num(s.conversion_purchases);
  r.purchase_value = round2(num(s.conversion_purchases_value) / MICRO);
  if (objective === "Leads") r.leads = num(s.conversion_sign_ups);
  return setResults(r, objective);
}

const FIELDS = "impressions,swipes,spend,video_views,conversion_purchases,conversion_purchases_value,conversion_sign_ups";

type Timeseries = { start_time: string; stats: SnapStats }[];
type StatNode = { id: string; type?: string; timeseries?: Timeseries; breakdown_stats?: { ad?: StatNode[] } };

export const snapchatConnector: Connector = {
  key: "snapchat",
  label: "Snapchat",
  platforms: ["snapchat", "snap"],
  auth: "oauth",
  appFields: [{ key: "client_id" }, { key: "client_secret", secret: true }],
  setupUrl: "https://business.snapchat.com",

  authorizeUrl(app, redirectUri, state) {
    requireApp(app, ["client_id"]);
    const qs = new URLSearchParams({ client_id: app.client_id, redirect_uri: redirectUri, response_type: "code", scope: "snapchat-marketing-api", state });
    return `${AUTH}/authorize?${qs}`;
  },

  async exchangeCode(app, code, redirectUri) {
    requireApp(app, ["client_id", "client_secret"]);
    const t = await oauthToken(`${AUTH}/access_token`, { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: app.client_id, client_secret: app.client_secret });
    return JSON.stringify(t);
  },

  async testConnection(ctx) {
    const me = await get<{ me?: { display_name?: string; email?: string } }>(ctx, "me");
    const orgs = await get<{ organizations?: { organization: { name: string; ad_accounts?: { id: string; name: string; currency: string; timezone: string }[] } }[] }>(ctx, "me/organizations", { with_ad_accounts: "true" });
    const accounts = (orgs.organizations ?? []).flatMap((o) => (o.organization.ad_accounts ?? []).map((a) => ({ id: a.id, name: `${a.name} (${o.organization.name})`, currency: a.currency, timezone: a.timezone })));
    return { name: me.me?.display_name || me.me?.email || "Snapchat", accounts };
  },

  async listCampaigns(ctx, raw) {
    const id = accountId(raw);
    if (!id) throw new ConnectorError("accountNotFound");
    const camps = await memo(ctx, `snap:campaigns:${id}`, () => list<SnapCampaign>(ctx, `adaccounts/${id}/campaigns`, "campaigns", "campaign"));
    return camps.map((c): RemoteCampaign => {
      const daily = num(c.daily_budget_micro) / MICRO;
      const life = num(c.lifetime_spend_cap_micro) / MICRO;
      const ended = c.end_time && c.end_time < new Date().toISOString();
      return {
        externalId: c.id,
        name: c.name,
        objective: mapSnapObjective(c.objective_v2_properties?.objective_v2_type ?? c.objective),
        status: ended ? "ended" : c.status === "ACTIVE" ? "active" : c.status === "PAUSED" ? "paused" : undefined,
        budgetType: daily ? "daily" : life ? "lifetime" : undefined,
        budget: daily || life || undefined,
        startDate: c.start_time?.slice(0, 10),
        endDate: c.end_time?.slice(0, 10),
      };
    });
  },

  async fetchDaily(ctx, raw, range: FetchRange) {
    const id = accountId(raw);
    if (!id) throw new ConnectorError("accountNotFound");
    const [acc, camps, squads, ads] = await Promise.all([
      memo(ctx, `snap:acc:${id}`, () => get<{ adaccounts?: { adaccount: { timezone: string } }[] }>(ctx, `adaccounts/${id}`)),
      memo(ctx, `snap:campaigns:${id}`, () => list<SnapCampaign>(ctx, `adaccounts/${id}/campaigns`, "campaigns", "campaign")),
      memo(ctx, `snap:squads:${id}`, () => list<{ id: string; name: string; campaign_id: string }>(ctx, `adaccounts/${id}/adsquads`, "adsquads", "adsquad")),
      memo(ctx, `snap:ads:${id}`, () => list<{ id: string; name: string; ad_squad_id: string }>(ctx, `adaccounts/${id}/ads`, "ads", "ad")),
    ]);
    const tz = acc.adaccounts?.[0]?.adaccount.timezone || "UTC";
    const squad = new Map(squads.map((s) => [s.id, s]));
    const ad = new Map(ads.map((a) => [a.id, a]));
    // Only campaigns that could have run in the range.
    const live = camps.filter((c) => (!c.start_time || c.start_time.slice(0, 10) <= range.until) && (!c.end_time || c.end_time.slice(0, 10) >= range.since));
    const rows = [];
    let line = 0;
    for (const part of splitRange(range, 31)) {
      const start = `${part.since}T00:00:00.000${tzOffset(tz, part.since)}`;
      const endDay = addDays(part.until, 1);
      const end = `${endDay}T00:00:00.000${tzOffset(tz, endDay)}`;
      for (const c of live) {
        const b = await get<{ timeseries_stats?: { timeseries_stat: StatNode }[] }>(ctx, `campaigns/${c.id}/stats`, { granularity: "DAY", breakdown: "ad", fields: FIELDS, start_time: start, end_time: end });
        for (const ts of b.timeseries_stats ?? []) {
          for (const node of ts.timeseries_stat.breakdown_stats?.ad ?? []) {
            const a = ad.get(node.id);
            const s = a ? squad.get(a.ad_squad_id) : undefined;
            for (const day of node.timeseries ?? []) {
              if (!num(day.stats.spend) && !num(day.stats.impressions)) continue;
              const date = day.start_time.slice(0, 10);
              rows.push(snapStatsToRow(date, day.stats, { campaign: c, squadId: s?.id ?? "", squadName: s?.name ?? "", adId: node.id, adName: a?.name ?? node.id }, ++line));
            }
          }
        }
      }
    }
    return rows;
  },
};
