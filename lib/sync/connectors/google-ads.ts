import type { Campaign } from "@/types/entities";
import { ConnectorError, type ConnContext, type Connector, type FetchRange, type RemoteCampaign } from "../types";
import { emptyRow, http, memo, num, oauthToken, parseOAuth, requireApp, round2 } from "./common";

/**
 * Google Ads API (REST). Access depends on the Google Cloud project of the
 * OAuth client (Explorer access is enough for reporting); the developer token
 * is optional since September 2026 and only sent when saved.
 */
export const GOOGLE_ADS_API_VERSION = process.env.GOOGLE_ADS_API_VERSION || "v26";
const BASE = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}`;
const MICRO = 1_000_000;

export function googleError(status: number, body: unknown): ConnectorError {
  const e = ((body ?? {}) as { error?: { message?: string; status?: string; details?: { errors?: { errorCode?: Record<string, string>; message?: string }[] }[] } }).error;
  const codes = (e?.details ?? []).flatMap((d) => d.errors ?? []).map((x) => Object.values(x.errorCode ?? {}).join(""));
  const msg = `${codes.join(",")} ${e?.message ?? ""}`.trim().slice(0, 200);
  if (/NOT_APPROVED|DEVELOPER_TOKEN_NOT_APPROVED|TEST_ACCOUNT/i.test(msg)) return new ConnectorError("googleNotApproved", msg);
  if (status === 401 || /UNAUTHENTICATED|invalid_grant/i.test(msg)) return new ConnectorError("badToken", msg);
  if (status === 403 || /PERMISSION_DENIED|USER_PERMISSION_DENIED|CUSTOMER_NOT_ENABLED/i.test(msg)) return new ConnectorError("noAccess", msg);
  if (status === 429 || /RESOURCE_EXHAUSTED|QUOTA/i.test(msg)) return new ConnectorError("rateLimit", msg);
  if (status === 404 || /CUSTOMER_NOT_FOUND|INVALID_CUSTOMER_ID/i.test(msg)) return new ConnectorError("accountNotFound", msg);
  return new ConnectorError("apiError", msg || `HTTP ${status}`);
}

const customerId = (raw: string) => raw.replace(/\D/g, "");

async function accessToken(ctx: ConnContext): Promise<string> {
  return memo(ctx, "google:access", async () => {
    const t = parseOAuth(ctx.token);
    if (t.expires_at > Date.now() + 60_000) return t.access_token;
    requireApp(ctx.app, ["client_id", "client_secret"]);
    if (!t.refresh_token) throw new ConnectorError("badToken", "reconnect");
    const next = await oauthToken("https://oauth2.googleapis.com/token", { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: ctx.app.client_id, client_secret: ctx.app.client_secret });
    // Google keeps the same refresh token; only the short access token is new, so nothing to save.
    return next.access_token;
  });
}

async function headers(ctx: ConnContext, loginCustomerId?: string) {
  const h: Record<string, string> = { Authorization: `Bearer ${await accessToken(ctx)}`, "Content-Type": "application/json" };
  if (ctx.app.developer_token) h["developer-token"] = ctx.app.developer_token;
  const login = customerId(loginCustomerId ?? ctx.app.login_customer_id ?? "");
  if (login) h["login-customer-id"] = login;
  return h;
}

export async function gaql<T>(ctx: ConnContext, cid: string, query: string, loginCustomerId?: string): Promise<T[]> {
  const out: T[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < 100; i++) {
    const { status, body } = await http(`${BASE}/customers/${cid}/googleAds:search`, {
      method: "POST",
      headers: await headers(ctx, loginCustomerId),
      body: JSON.stringify(pageToken ? { query, pageToken } : { query }),
    });
    if (status >= 400) throw googleError(status, body);
    const b = body as { results?: T[]; nextPageToken?: string };
    out.push(...(b.results ?? []));
    pageToken = b.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

export function mapChannel(t?: string): Campaign["objective"] | undefined {
  const s = (t ?? "").toUpperCase();
  if (s === "VIDEO" || s === "DEMAND_GEN" || s === "DISPLAY") return s === "VIDEO" ? "Awareness" : "Traffic";
  if (s === "SHOPPING" || s === "PERFORMANCE_MAX") return "Sales";
  return undefined;
}

export interface GoogleRow {
  campaign: { id: string; name: string; advertisingChannelType?: string };
  segments: { date: string };
  metrics: { costMicros?: string; impressions?: string; clicks?: string; conversions?: number; conversionsValue?: number };
}

/** Campaign-level days (Performance Max has no ad level). Results are Google's "Conversions". */
export function googleRowToImport(g: GoogleRow, line = 0) {
  const r = emptyRow(g.segments.date, line);
  r.campaign_external_id = String(g.campaign.id);
  r.campaign_name = g.campaign.name;
  r.spend = round2(num(g.metrics.costMicros) / MICRO);
  r.impressions = num(g.metrics.impressions);
  r.clicks = num(g.metrics.clicks);
  r.link_clicks = r.clicks;
  r.purchase_value = round2(num(g.metrics.conversionsValue));
  const conv = round2(num(g.metrics.conversions));
  if (mapChannel(g.campaign.advertisingChannelType) === "Awareness") {
    r.results = r.impressions;
    r.result_type = "impressions";
  } else {
    r.results = conv;
    r.result_type = "conversion";
  }
  return r;
}

export const googleAdsConnector: Connector = {
  key: "google",
  label: "Google Ads",
  platforms: ["google ads", "google", "youtube", "youtube ads"],
  auth: "oauth",
  appFields: [{ key: "client_id" }, { key: "client_secret", secret: true }, { key: "developer_token", secret: true, optional: true }, { key: "login_customer_id", optional: true }],
  setupUrl: "https://console.cloud.google.com/apis/library/googleads.googleapis.com",

  authorizeUrl(app, redirectUri, state) {
    requireApp(app, ["client_id"]);
    const qs = new URLSearchParams({ client_id: app.client_id, redirect_uri: redirectUri, response_type: "code", scope: "https://www.googleapis.com/auth/adwords", access_type: "offline", prompt: "consent", state });
    return `https://accounts.google.com/o/oauth2/v2/auth?${qs}`;
  },

  async exchangeCode(app, code, redirectUri) {
    requireApp(app, ["client_id", "client_secret"]);
    const t = await oauthToken("https://oauth2.googleapis.com/token", { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: app.client_id, client_secret: app.client_secret });
    if (!t.refresh_token) throw new ConnectorError("badToken", "no refresh token, remove app access in your Google account and connect again");
    return JSON.stringify(t);
  },

  async testConnection(ctx) {
    const { status, body } = await http(`${BASE}/customers:listAccessibleCustomers`, { headers: await headers(ctx) });
    if (status >= 400) throw googleError(status, body);
    const ids = ((body as { resourceNames?: string[] }).resourceNames ?? []).map((r) => r.split("/")[1]);
    const accounts: { id: string; name: string; currency: string; timezone: string }[] = [];
    for (const id of ids.slice(0, 30)) {
      type C = { customerClient: { id: string; descriptiveName?: string; currencyCode?: string; timeZone?: string; manager?: boolean; level?: number } };
      // Lists the account itself and, for a manager, the accounts under it.
      const rows = await gaql<C>(ctx, id, "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.level FROM customer_client WHERE customer_client.level <= 1", id).catch(() => [] as C[]);
      for (const r of rows) {
        const c = r.customerClient;
        if (c.manager || accounts.some((a) => a.id === String(c.id))) continue;
        accounts.push({ id: String(c.id), name: c.descriptiveName ?? String(c.id), currency: c.currencyCode ?? "", timezone: c.timeZone ?? "" });
      }
    }
    return { name: "Google Ads", accounts };
  },

  async listCampaigns(ctx, raw) {
    const cid = customerId(raw);
    if (!cid) throw new ConnectorError("accountNotFound");
    type R = { campaign: { id: string; name: string; status?: string; advertisingChannelType?: string }; campaignBudget?: { amountMicros?: string } };
    const rows = await memo(ctx, `google:campaigns:${cid}`, () =>
      gaql<R>(ctx, cid, "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED'"),
    );
    return rows.map((r): RemoteCampaign => {
      const budget = num(r.campaignBudget?.amountMicros) / MICRO;
      return {
        externalId: String(r.campaign.id),
        name: r.campaign.name,
        objective: mapChannel(r.campaign.advertisingChannelType),
        status: r.campaign.status === "ENABLED" ? "active" : r.campaign.status === "PAUSED" ? "paused" : undefined,
        budgetType: budget ? "daily" : undefined,
        budget: budget || undefined,
      };
    });
  },

  async fetchDaily(ctx, raw, range: FetchRange) {
    const cid = customerId(raw);
    if (!cid) throw new ConnectorError("accountNotFound");
    const rows = await gaql<GoogleRow>(
      ctx,
      cid,
      `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '${range.since}' AND '${range.until}' AND metrics.impressions > 0`,
    );
    return rows.map((r, i) => googleRowToImport(r, i + 1));
  },
};
