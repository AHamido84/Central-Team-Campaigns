import type { Campaign } from "@/types/entities";
import type { ImportRow } from "@/lib/import/transform";

/** A campaign as the platform reports it, used to create and update campaigns here. */
export interface RemoteCampaign {
  externalId: string;
  name: string;
  objective?: Campaign["objective"];
  status?: Campaign["status"];
  budgetType?: Campaign["budget_type"];
  budget?: number;
  startDate?: string;
  endDate?: string;
}

export interface FetchRange {
  since: string; // YYYY-MM-DD
  until: string;
}

/** Thrown with a short key the settings page can translate (badToken, rateLimit, noAccess, ...). */
export class ConnectorError extends Error {
  constructor(
    public readonly key: string,
    public readonly detail = "",
  ) {
    super(detail ? `${key}:${detail}` : key);
  }
}

/**
 * One connector per ad platform. To add TikTok, Snapchat or Google Ads, add a
 * file in lib/sync/connectors that implements this and register it in
 * lib/sync/registry.ts. Nothing else in the app needs to change.
 */
export interface Connector {
  key: string;
  /** Shown in the import history, e.g. "Meta". */
  label: string;
  /** Platform names (Platforms tab) it serves, lower case. */
  platforms: string[];
  /** Environment variables it needs. */
  envKeys: string[];
  isConfigured(): boolean;
  /** Who the token belongs to and which ad accounts it can read. */
  testConnection(): Promise<{ name: string; accounts: { id: string; name: string; currency: string; timezone: string }[] }>;
  listCampaigns(accountId: string): Promise<RemoteCampaign[]>;
  /** Daily rows at ad level, in the same shape the file import uses. */
  fetchDaily(accountId: string, range: FetchRange): Promise<ImportRow[]>;
}
