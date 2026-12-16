import { createHmac, randomBytes } from "node:crypto";
import { addDays } from "@/lib/dates";
import type { Campaign } from "@/types/entities";
import { ConnectorError, type ConnContext, type Connector, type FetchRange, type RemoteCampaign } from "../types";
import { emptyRow, http, memo, num, requireApp, round2, setResults, splitRange, statusError, tzOffset } from "./common";

/** X Ads API (OAuth 1.0a). Stats come per line item, at most 20 ids and 7 days per call. */
export const X_ADS_API_VERSION = "12";
const BASE = `https://ads-api.x.com/${X_ADS_API_VERSION}`;
const MICRO = 1_000_000;

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** RFC 5849 HMAC-SHA1 Authorization header. */
export function oauth1Header(method: string, url: string, params: Record<string, string>, keys: { consumer_key: string; consumer_secret: string; token: string; token_secret: string }, nonce = randomBytes(16).toString("hex"), timestamp = String(Math.floor(Date.now() / 1000))) {
  const oauth: Record<string, string> = {
    oauth_consumer_key: keys.consumer_key,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_token: keys.token,
    oauth_version: "1.0",
  };
  const all = { ...params, ...oauth };
  const paramStr = Object.keys(all)
    .sort()
    .map((k) => `${enc(k)}=${enc(all[k])}`)
    .join("&");
  const base = [method.toUpperCase(), enc(url), enc(paramStr)].join("&");
  const signature = createHmac("sha1", `${enc(keys.consumer_secret)}&${enc(keys.token_secret)}`).update(base).digest("base64");
  return "OAuth " + Object.entries({ ...oauth, oauth_signature: signature }).map(([k, v]) => `${enc(k)}="${enc(v)}"`).join(", ");
}

function creds(ctx: ConnContext) {
  requireApp(ctx.app, ["consumer_key", "consumer_secret"]);
  let t: { access_token?: string; access_token_secret?: string } = {};
  try {
    t = JSON.parse(ctx.token);
  } catch {
    /* empty */
  }
  if (!t.access_token || !t.access_token_secret) throw new ConnectorError("notConfigured");
  return { consumer_key: ctx.app.consumer_key, consumer_secret: ctx.app.consumer_secret, token: t.access_token, token_secret: t.access_token_secret };
}

export function xError(status: number, body: unknown): ConnectorError {
  const e = ((body ?? {}) as { errors?: { code?: string; message?: string }[] }).errors?.[0];
  const msg = `${e?.code ?? ""} ${e?.message ?? ""}`.trim();
  if (status === 401 || /UNAUTHORIZED|INVALID_CREDENTIALS/i.test(msg)) return new ConnectorError("badToken", msg);
  if (status === 403) return new ConnectorError("noAccess", msg);
  if (status === 429 || /RATE_LIMIT|OVER_CAPACITY/i.test(msg)) return new ConnectorError("rateLimit", msg);
  return statusError(status, msg);
}

async function get<T>(ctx: ConnContext, path: string, params: Record<string, string> = {}): Promise<T> {
  const url = `${BASE}/${path}`;
  const { status, body } = await http(`${url}${Object.keys(params).length ? `?${new URLSearchParams(params)}` : ""}`, {
    headers: { Authorization: oauth1Header("GET", url, params, creds(ctx)) },
  });
  if (status >= 400) throw xError(status, body);
  return body as T;
}

async function list<T>(ctx: ConnContext, path: string, params: Record<string, string> = {}): Promise<T[]> {
  const out: T[] = [];
  let cursor = "";
  for (let i = 0; i < 50; i++) {
    const b = await get<{ data?: T[]; next_cursor?: string | null }>(ctx, path, { count: "1000", with_deleted: "true", ...params, ...(cursor ? { cursor } : {}) });
    out.push(...(b.data ?? []));
    if (!b.next_cursor) break;
    cursor = b.next_cursor;
  }
  return out;
}

const accountId = (raw: string) => raw.trim().replace(/^.*\/accounts\//, "").replace(/[^a-z0-9]/gi, "");

export function mapXObjective(o?: string): Campaign["objective"] | undefined {
  const s = (o ?? "").toUpperCase();
  if (s === "WEBSITE_CONVERSIONS" || s === "APP_ENGAGEMENTS") return "Sales";
  if (s === "WEBSITE_CLICKS" || s === "APP_INSTALLS") return "Traffic";
  if (s === "REACH" || s === "AWARENESS") return "Awareness";
  if (s === "ENGAGEMENTS" || s === "VIDEO_VIEWS" || s === "PREROLL_VIEWS" || s === "FOLLOWERS") return "Engagement";
  return undefined;
}

interface XLineItem {
  id: string;
  name: string;
  campaign_id: string;
  objective?: string;
}
interface XCampaign {
  id: string;
  name: string;
  entity_status?: string;
  deleted?: boolean;
  daily_budget_amount_local_micro?: number | null;
  total_budget_amount_local_micro?: number | null;
  start_time?: string | null;
  end_time?: string | null;
}

export const xConnector: Connector = {
  key: "x",
  label: "X",
  platforms: ["x", "twitter", "x (twitter)"],
  auth: "token",
  appFields: [{ key: "consumer_key" }, { key: "consumer_secret", secret: true }],
  tokenFields: [{ key: "access_token" }, { key: "access_token_secret", secret: true }],
  setupUrl: "https://developer.x.com/en/portal/dashboard",

  async testConnection(ctx) {
    const accounts = await list<{ id: string; name: string; timezone: string }>(ctx, "accounts");
    return { name: "X", accounts: accounts.map((a) => ({ id: a.id, name: a.name, currency: "", timezone: a.timezone })) };
  },

  async listCampaigns(ctx, raw) {
    const id = accountId(raw);
    if (!id) throw new ConnectorError("accountNotFound");
    const [camps, items] = await Promise.all([
      memo(ctx, `x:campaigns:${id}`, () => list<XCampaign>(ctx, `accounts/${id}/campaigns`)),
      memo(ctx, `x:items:${id}`, () => list<XLineItem>(ctx, `accounts/${id}/line_items`)),
    ]);
    return camps.map((c): RemoteCampaign => {
      const daily = num(c.daily_budget_amount_local_micro) / MICRO;
      const total = num(c.total_budget_amount_local_micro) / MICRO;
      return {
        externalId: c.id,
        name: c.name,
        objective: mapXObjective(items.find((i) => i.campaign_id === c.id)?.objective),
        status: c.deleted ? "ended" : c.entity_status === "ACTIVE" ? "active" : c.entity_status === "PAUSED" ? "paused" : undefined,
        budgetType: daily ? "daily" : total ? "lifetime" : undefined,
        budget: daily || total || undefined,
        startDate: c.start_time?.slice(0, 10),
        endDate: c.end_time?.slice(0, 10),
      };
    });
  },

  async fetchDaily(ctx, raw, range: FetchRange) {
    const id = accountId(raw);
    if (!id) throw new ConnectorError("accountNotFound");
    const [acc, camps, items] = await Promise.all([
      memo(ctx, `x:acc:${id}`, () => get<{ data?: { timezone?: string } }>(ctx, `accounts/${id}`)),
      memo(ctx, `x:campaigns:${id}`, () => list<XCampaign>(ctx, `accounts/${id}/campaigns`)),
      memo(ctx, `x:items:${id}`, () => list<XLineItem>(ctx, `accounts/${id}/line_items`)),
    ]);
    const tz = acc.data?.timezone || "UTC";
    const campaign = new Map(camps.map((c) => [c.id, c]));
    // Skip line items of campaigns that ended before the range.
    const live = items.filter((li) => {
      const c = campaign.get(li.campaign_id);
      return !c?.end_time || c.end_time.slice(0, 10) >= range.since;
    });
    const rows = [];
    let line = 0;
    for (const part of splitRange(range, 7)) {
      const endDay = addDays(part.until, 1);
      // Midnight in the account's zone, written in UTC whole hours.
      const start = new Date(`${part.since}T00:00:00${tzOffset(tz, part.since)}`).toISOString().replace(/\.\d{3}Z$/, "Z");
      const end = new Date(`${endDay}T00:00:00${tzOffset(tz, endDay)}`).toISOString().replace(/\.\d{3}Z$/, "Z");
      for (let i = 0; i < live.length; i += 20) {
        const batch = live.slice(i, i + 20);
        const b = await get<{ data?: { id: string; id_data?: { metrics?: Record<string, number[] | null> }[] }[] }>(ctx, `stats/accounts/${id}`, {
          entity: "LINE_ITEM",
          entity_ids: batch.map((x) => x.id).join(","),
          granularity: "DAY",
          metric_groups: "ENGAGEMENT,BILLING",
          placement: "ALL_ON_TWITTER",
          start_time: start,
          end_time: end,
        });
        for (const d of b.data ?? []) {
          const li = batch.find((x) => x.id === d.id);
          if (!li) continue;
          const c = campaign.get(li.campaign_id);
          const m = d.id_data?.[0]?.metrics ?? {};
          const at = (k: string, n: number) => num(m[k]?.[n]);
          for (let n = 0, day = part.since; day <= part.until; n++, day = addDays(day, 1)) {
            const spend = at("billed_charge_local_micro", n) / MICRO;
            const impressions = at("impressions", n);
            if (!spend && !impressions) continue;
            const r = emptyRow(day, ++line);
            r.campaign_external_id = li.campaign_id;
            r.campaign_name = c?.name ?? li.campaign_id;
            r.adset_external_id = li.id;
            r.adset_name = li.name;
            r.spend = round2(spend);
            r.impressions = impressions;
            r.clicks = at("clicks", n);
            r.link_clicks = at("url_clicks", n);
            r.engagement = at("engagements", n);
            rows.push(setResults(r, mapXObjective(li.objective)));
          }
        }
      }
    }
    return rows;
  },
};
