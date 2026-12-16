import { metaConnector } from "./connectors/meta";
import type { Connector } from "./types";

export const CONNECTORS: Connector[] = [metaConnector];

export function connectorFor(platformName: string): Connector | undefined {
  const n = platformName.trim().toLowerCase();
  return CONNECTORS.find((c) => c.platforms.includes(n));
}

export const connectorByKey = (key: string) => CONNECTORS.find((c) => c.key === key);
