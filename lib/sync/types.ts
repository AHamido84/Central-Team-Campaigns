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

/** A credential field typed by an Admin (app keys, or a token pasted per company). */
export interface CredentialField {
  key: string;
  /** Shown as a password box and masked afterwards. */
  secret?: boolean;
  optional?: boolean;
}

/**
 * What a connector gets for one company: the company's saved credential
 * (a token, or JSON for OAuth and multi-field logins), the platform app's keys
 * (client id / secret), and a way to store a refreshed token.
 */
export interface ConnContext {
  token: string;
  app: Record<string, string>;
  save?: (token: string) => Promise<void>;
}

export interface TestResult {
  name: string;
  accounts: { id: string; name: string; currency: string; timezone: string }[];
}

/**
 * One connector per ad platform. To add a platform, add a file in
 * lib/sync/connectors that implements this and register it in
 * lib/sync/registry.ts. Nothing else in the app needs to change.
 */
export interface Connector {
  key: string;
  /** Shown in the import history, e.g. "Meta". */
  label: string;
  /** Platform names (Platforms tab) it serves, lower case. */
  platforms: string[];
  /**
   * "token": an Admin pastes the company's token (or `tokenFields`).
   * "oauth": an Admin presses Connect and signs in on the platform.
   */
  auth: "token" | "oauth";
  /** Keys of the platform app, entered once in Settings → Ad platforms. */
  appFields?: CredentialField[];
  /** For auth "token" with more than one value; stored as JSON. Default: one token. */
  tokenFields?: CredentialField[];
  /** Where the Admin creates the app and finds its keys. */
  setupUrl?: string;
  /** For auth "oauth". */
  authorizeUrl?(app: Record<string, string>, redirectUri: string, state: string): string;
  /** For auth "oauth": turns the code from the callback into the value we store. */
  exchangeCode?(app: Record<string, string>, code: string, redirectUri: string): Promise<string>;
  /** Who the credential belongs to and which ad accounts it can read. */
  testConnection(ctx: ConnContext): Promise<TestResult>;
  listCampaigns(ctx: ConnContext, accountId: string): Promise<RemoteCampaign[]>;
  /** Daily rows (ad level when the platform allows), in the same shape the file import uses. */
  fetchDaily(ctx: ConnContext, accountId: string, range: FetchRange): Promise<ImportRow[]>;
}
