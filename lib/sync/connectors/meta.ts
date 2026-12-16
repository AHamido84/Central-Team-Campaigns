import type { Campaign } from "@/types/entities";
import type { ImportRow } from "@/lib/import/transform";
import { ConnectorError, type Connector, type FetchRange, type RemoteCampaign } from "../types";

/** Pinned Graph API version. Meta supports each version for about two years. */
export const META_API_VERSION = process.env.META_API_VERSION || "v26.0";
const BASE = "https://graph.facebook.com";

type Action = { action_type: string; value: string };
export interface MetaInsight {
  date_start: string;
  date_stop?: string;
  campaign_id?: string;
  campaign_name?: string;
  adset_id?: string;
  adset_name?: string;
  ad_id?: string;
  ad_name?: string;
  objective?: string;
  spend?: string;
  impressions?: string;
  reach?: string;
  frequency?: string;
  clicks?: string;
  inline_link_clicks?: string;
  actions?: Action[];
  action_values?: Action[];
  video_play_actions?: Action[];
  video_thruplay_watched_actions?: Action[];
}

const INSIGHT_FIELDS = [
  "date_start", "date_stop", "campaign_id", "campaign_name", "adset_id", "adset_name", "ad_id", "ad_name", "objective",
  "spend", "impressions", "reach", "frequency", "clicks", "inline_link_clicks", "actions", "action_values",
  "video_play_actions", "video_thruplay_watched_actions",
].join(",");

/** `act_123` from "123", "act_123" or a pasted Ads Manager link. */
export function normalizeAccountId(raw: string): string {
  const s = raw.trim();
  const fromUrl = s.match(/act=(\d+)/);
  if (fromUrl) return `act_${fromUrl[1]}`;
  const digits = s.replace(/^act_/i, "").replace(/\D/g, "");
  return digits ? `act_${digits}` : "";
}

const num = (v: string | undefined) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** First action type in `types` that is present (Meta reports the same lead under several names). */
export function pick(list: Action[] | undefined, types: string[]): number {
  if (!list) return 0;
  for (const t of types) {
    const a = list.find((x) => x.action_type === t);
    if (a) return num(a.value);
  }
  return 0;
}
const sum = (list: Action[] | undefined) => (list ?? []).reduce((s, a) => s + num(a.value), 0);

const LEAD_TYPES = ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "onsite_conversion.lead"];
const MESSAGE_TYPES = ["onsite_conversion.messaging_conversation_started_7d", "onsite_conversion.total_messaging_connection"];
const PURCHASE_TYPES = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"];

export function mapObjective(o: string | undefined): Campaign["objective"] | undefined {
  switch ((o ?? "").toUpperCase()) {
    case "OUTCOME_LEADS":
    case "LEAD_GENERATION":
      return "Leads";
    case "OUTCOME_SALES":
    case "CONVERSIONS":
    case "PRODUCT_CATALOG_SALES":
      return "Sales";
    case "OUTCOME_AWARENESS":
    case "REACH":
    case "BRAND_AWARENESS":
      return "Awareness";
    case "OUTCOME_TRAFFIC":
    case "LINK_CLICKS":
      return "Traffic";
    case "MESSAGES":
      return "Messages";
    case "OUTCOME_ENGAGEMENT":
    case "POST_ENGAGEMENT":
    case "VIDEO_VIEWS":
    case "OUTCOME_APP_PROMOTION":
      return "Engagement";
    default:
      return undefined;
  }
}

export function mapStatus(effective: string | undefined, stopTime?: string): Campaign["status"] | undefined {
  const s = (effective ?? "").toUpperCase();
  if (stopTime && new Date(stopTime).getTime() < Date.now() && s !== "PAUSED") return "ended";
  if (["ACTIVE", "IN_PROCESS", "WITH_ISSUES", "PENDING_REVIEW", "PREAPPROVED"].includes(s)) return "active";
  if (["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"].includes(s)) return "paused";
  if (["DELETED", "ARCHIVED"].includes(s)) return "ended";
  return undefined;
}

/**
 * One Meta insights row (one ad, one day) to the import row shape. "Results"
 * follow the campaign objective the way Ads Manager shows them.
 */
export function insightToRow(i: MetaInsight, line = 0): ImportRow {
  const leads = pick(i.actions, LEAD_TYPES);
  const messages = pick(i.actions, MESSAGE_TYPES);
  const purchases = pick(i.actions, PURCHASE_TYPES);
  const link_clicks = num(i.inline_link_clicks);
  const reach = num(i.reach);
  const engagement = pick(i.actions, ["post_engagement"]);
  const objective = mapObjective(i.objective);
  let results = 0;
  let result_type = "";
  const set = (n: number, type: string) => {
    results = n;
    result_type = type;
  };
  if (objective === "Leads") {
    if (leads || !messages) set(leads, "lead");
    else set(messages, "messaging_conversation_started");
  }
  else if (objective === "Sales") set(purchases, "purchase");
  else if (objective === "Engagement" && messages) set(messages, "messaging_conversation_started");
  else if (objective === "Engagement") set(engagement, "post_engagement");
  else if (objective === "Traffic") set(link_clicks, "link_click");
  else if (objective === "Awareness") set(reach, "reach");
  else if (leads) set(leads, "lead");
  else if (messages) set(messages, "messaging_conversation_started");
  else if (purchases) set(purchases, "purchase");
  else set(link_clicks, "link_click");

  return {
    line,
    date: i.date_start,
    campaign_name: i.campaign_name ?? "",
    campaign_external_id: i.campaign_id ?? "",
    adset_name: i.adset_name ?? "",
    adset_external_id: i.adset_id ?? "",
    ad_name: i.ad_name ?? "",
    ad_external_id: i.ad_id ?? "",
    result_type,
    spend: num(i.spend),
    impressions: num(i.impressions),
    reach,
    frequency: num(i.frequency),
    clicks: num(i.clicks),
    link_clicks,
    ctr: 0,
    cpc: 0,
    cpm: 0,
    results,
    cost_per_result: 0,
    leads,
    messages,
    purchases,
    purchase_value: Math.round(pick(i.action_values, PURCHASE_TYPES) * 100) / 100,
    roas: 0,
    video_views: sum(i.video_play_actions),
    video_3s_views: pick(i.actions, ["video_view"]),
    thruplay: sum(i.video_thruplay_watched_actions),
    engagement,
    issues: [],
  };
}

function token() {
  return (process.env.META_ACCESS_TOKEN ?? "").trim();
}

/** Graph API GET that follows paging.next and turns Meta errors into ConnectorError keys. */
async function graph<T>(path: string, params: Record<string, string> = {}, opts: { all?: boolean; max?: number } = {}): Promise<T[]> {
  const t = token();
  if (!t) throw new ConnectorError("notConfigured");
  const qs = new URLSearchParams({ ...params, access_token: t });
  let url: string | null = `${BASE}/${META_API_VERSION}/${path}?${qs}`;
  const out: T[] = [];
  let pages = 0;
  while (url) {
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(45_000), cache: "no-store" });
    } catch (e) {
      throw new ConnectorError("network", (e as Error).name === "TimeoutError" ? "timeout" : "");
    }
    const body = (await res.json().catch(() => ({}))) as { data?: T[]; paging?: { next?: string }; error?: { message?: string; code?: number; error_subcode?: number } } & T;
    if (!res.ok || body.error) throw metaError(body.error, res.status);
    if (Array.isArray(body.data)) out.push(...body.data);
    else return [body as T];
    pages++;
    url = opts.all && body.paging?.next && pages < (opts.max ?? 200) ? body.paging.next : null;
  }
  return out;
}

export function metaError(err: { message?: string; code?: number; error_subcode?: number } | undefined, status: number): ConnectorError {
  const code = err?.code;
  const msg = (err?.message ?? "").slice(0, 200);
  if (code === 190 || status === 401) return new ConnectorError("badToken", msg);
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80004) return new ConnectorError("rateLimit", msg);
  if (code === 10 || code === 200 || code === 294 || status === 403) return new ConnectorError("noAccess", msg);
  if (code === 100 && /does not exist|cannot be loaded|Unsupported get request/i.test(msg)) return new ConnectorError("accountNotFound", msg);
  return new ConnectorError("apiError", msg || `HTTP ${status}`);
}

export const metaConnector: Connector = {
  key: "meta",
  label: "Meta",
  platforms: ["meta", "facebook", "instagram"],
  envKeys: ["META_ACCESS_TOKEN"],
  isConfigured: () => token().length > 20,

  async testConnection() {
    const [me] = await graph<{ id: string; name: string }>("me", { fields: "id,name" });
    const accounts = await graph<{ id: string; name: string; currency: string; timezone_name: string }>(
      "me/adaccounts",
      { fields: "id,name,currency,timezone_name", limit: "200" },
      { all: true, max: 10 },
    );
    return { name: me?.name ?? "", accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: a.currency, timezone: a.timezone_name })) };
  },

  async listCampaigns(accountId) {
    const id = normalizeAccountId(accountId);
    if (!id) throw new ConnectorError("accountNotFound");
    const rows = await graph<{ id: string; name: string; objective?: string; effective_status?: string; daily_budget?: string; lifetime_budget?: string; start_time?: string; stop_time?: string }>(
      `${id}/campaigns`,
      { fields: "id,name,objective,effective_status,daily_budget,lifetime_budget,start_time,stop_time", limit: "200" },
      { all: true, max: 50 },
    );
    return rows.map((c): RemoteCampaign => {
      const daily = num(c.daily_budget);
      const lifetime = num(c.lifetime_budget);
      return {
        externalId: c.id,
        name: c.name,
        objective: mapObjective(c.objective),
        status: mapStatus(c.effective_status, c.stop_time),
        // Budgets come in the account currency's smallest unit (halalas for SAR).
        budgetType: lifetime && !daily ? "lifetime" : daily ? "daily" : undefined,
        budget: (daily || lifetime) / 100 || undefined,
        startDate: c.start_time?.slice(0, 10),
        endDate: c.stop_time?.slice(0, 10),
      };
    });
  },

  async fetchDaily(accountId, range: FetchRange) {
    const id = normalizeAccountId(accountId);
    if (!id) throw new ConnectorError("accountNotFound");
    const rows = await graph<MetaInsight>(
      `${id}/insights`,
      {
        level: "ad",
        time_increment: "1",
        time_range: JSON.stringify({ since: range.since, until: range.until }),
        fields: INSIGHT_FIELDS,
        use_account_attribution_setting: "true",
        limit: "500",
      },
      { all: true },
    );
    return rows.map((r, i) => insightToRow(r, i + 1));
  },
};
