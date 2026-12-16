import type { ImportRow } from "@/lib/import/transform";
import { addDays, diffDays } from "@/lib/dates";
import { ConnectorError, type FetchRange } from "../types";

export const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
};
export const round2 = (n: number) => Math.round(n * 100) / 100;

/** An empty import row for one day; connectors fill in what their platform reports. */
export function emptyRow(date: string, line = 0): ImportRow {
  return {
    line, date,
    campaign_name: "", campaign_external_id: "", adset_name: "", adset_external_id: "", ad_name: "", ad_external_id: "", result_type: "",
    spend: 0, impressions: 0, reach: 0, frequency: 0, clicks: 0, link_clicks: 0, ctr: 0, cpc: 0, cpm: 0,
    results: 0, cost_per_result: 0, leads: 0, messages: 0, purchases: 0, purchase_value: 0, roas: 0,
    video_views: 0, video_3s_views: 0, thruplay: 0, engagement: 0, issues: [],
  };
}

/** Sets results the way each objective counts them. */
export function setResults(r: ImportRow, objective: string | undefined) {
  const pick = (n: number, type: string) => {
    r.results = n;
    r.result_type = type;
  };
  if (objective === "Leads") pick(r.leads, "lead");
  else if (objective === "Sales") pick(r.purchases, "purchase");
  else if (objective === "Messages") pick(r.messages, "messaging_conversation_started");
  else if (objective === "Engagement") pick(r.engagement, "post_engagement");
  else if (objective === "Awareness") pick(r.reach || r.impressions, r.reach ? "reach" : "impressions");
  else if (objective === "Traffic") pick(r.link_clicks || r.clicks, "link_click");
  else if (r.leads) pick(r.leads, "lead");
  else if (r.purchases) pick(r.purchases, "purchase");
  else pick(r.link_clicks || r.clicks, "link_click");
  return r;
}

/** Splits a range into pieces of at most `days` days (platform limits). */
export function splitRange(range: FetchRange, days: number): FetchRange[] {
  const out: FetchRange[] = [];
  for (let s = range.since; s <= range.until; s = addDays(s, days)) {
    const e = addDays(s, days - 1);
    out.push({ since: s, until: e < range.until ? e : range.until });
  }
  return out;
}
export const rangeDays = (r: FetchRange) => diffDays(r.since, r.until) + 1;

/** UTC offset of an IANA zone on a date, as "+03:00". Platforms want day bounds in the account's zone. */
export function tzOffset(timeZone: string, date: string): string {
  try {
    const d = new Date(`${date}T12:00:00Z`);
    const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const m = part.match(/GMT([+-]\d{2}):?(\d{2})?/);
    return m ? `${m[1]}:${m[2] ?? "00"}` : "+00:00";
  } catch {
    return "+00:00";
  }
}

/** Date (YYYY-MM-DD) of an instant in a zone. */
export function dateIn(timeZone: string, iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

export type ErrorMapper = (status: number, body: unknown) => ConnectorError | null;

/** fetch with a timeout; network failures become ConnectorError("network"). */
export async function http(url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(45_000), cache: "no-store" });
  } catch (e) {
    throw new ConnectorError("network", (e as Error).name === "TimeoutError" ? "timeout" : "");
  }
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* keep text */
  }
  return { status: res.status, body };
}

/** Generic HTTP status → error key, used when a platform's own error codes don't say more. */
export function statusError(status: number, message: string): ConnectorError {
  const msg = message.slice(0, 200);
  if (status === 401) return new ConnectorError("badToken", msg);
  if (status === 403) return new ConnectorError("noAccess", msg);
  if (status === 404) return new ConnectorError("accountNotFound", msg);
  if (status === 429) return new ConnectorError("rateLimit", msg);
  return new ConnectorError("apiError", msg || `HTTP ${status}`);
}

/** OAuth 2 token endpoint call (code or refresh), form encoded. */
export async function oauthToken(url: string, params: Record<string, string>, opts: { basic?: [string, string] } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
  if (opts.basic) headers.Authorization = `Basic ${Buffer.from(`${opts.basic[0]}:${opts.basic[1]}`).toString("base64")}`;
  const { status, body } = await http(url, { method: "POST", headers, body: new URLSearchParams(params).toString() });
  const b = (body ?? {}) as { access_token?: string; refresh_token?: string; expires_in?: number; refresh_token_expires_in?: number; error?: string; error_description?: string };
  if (status >= 400 || !b.access_token) {
    const msg = `${b.error ?? ""} ${b.error_description ?? ""}`.trim();
    if (b.error === "invalid_grant" || status === 401) throw new ConnectorError("badToken", msg);
    if (b.error === "invalid_client") throw new ConnectorError("badAppKeys", msg);
    throw new ConnectorError("apiError", msg || `HTTP ${status}`);
  }
  return {
    access_token: b.access_token,
    refresh_token: b.refresh_token ?? "",
    expires_at: b.expires_in ? Date.now() + b.expires_in * 1000 : 0,
  };
}

export interface OAuthToken {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  /** Optional extras saved at connect time (e.g. Google login customer id). */
  [k: string]: unknown;
}

export function parseOAuth(token: string): OAuthToken {
  try {
    const t = JSON.parse(token) as OAuthToken;
    if (t && typeof t === "object" && t.access_token) return t;
  } catch {
    /* fall through */
  }
  throw new ConnectorError("badToken", "reconnect");
}

export function requireApp(app: Record<string, string>, keys: string[]) {
  const missing = keys.filter((k) => !app[k]);
  if (missing.length) throw new ConnectorError("appKeysMissing", missing.join(","));
}

const memoStore = new WeakMap<object, Map<string, Promise<unknown>>>();
/** Caches a lookup for the life of one sync run (the context object), e.g. campaign objectives. */
export function memo<T>(ctx: object, key: string, fn: () => Promise<T>): Promise<T> {
  let m = memoStore.get(ctx);
  if (!m) memoStore.set(ctx, (m = new Map()));
  if (!m.has(key)) m.set(key, fn().catch((e) => {
    m!.delete(key);
    throw e;
  }));
  return m.get(key) as Promise<T>;
}
