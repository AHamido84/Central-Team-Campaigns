import { googleAdsConnector } from "./connectors/google-ads";
import { linkedinConnector } from "./connectors/linkedin";
import { metaConnector } from "./connectors/meta";
import { snapchatConnector } from "./connectors/snapchat";
import { tiktokConnector } from "./connectors/tiktok";
import { xConnector } from "./connectors/x";
import type { Connector } from "./types";

export const CONNECTORS: Connector[] = [metaConnector, tiktokConnector, snapchatConnector, googleAdsConnector, xConnector, linkedinConnector];

export function connectorFor(platformName: string): Connector | undefined {
  const n = platformName.trim().toLowerCase();
  return CONNECTORS.find((c) => c.platforms.includes(n));
}

export const connectorByKey = (key: string) => CONNECTORS.find((c) => c.key === key);
