import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";

export const OAUTH_COOKIE = "oauth_state";

/** The callback address registered in each platform app. Must be identical at start and callback. */
export function redirectUri(provider: string, fallbackOrigin: string): string {
  const origin = (process.env.APP_URL || fallbackOrigin).replace(/\/$/, "");
  return `${origin}/api/oauth/${provider}/callback`;
}

export function newState(provider: string, companyId: string) {
  const nonce = randomBytes(24).toString("base64url");
  return { nonce, cookie: JSON.stringify({ nonce, provider, companyId }) };
}

/** Checks the state the platform sent back against the cookie set when the sign-in started. */
export function readState(cookie: string | undefined, state: string | null, provider: string): { companyId: string } | null {
  if (!cookie || !state) return null;
  try {
    const c = JSON.parse(cookie) as { nonce: string; provider: string; companyId: string };
    const a = Buffer.from(c.nonce);
    const b = Buffer.from(state);
    if (c.provider !== provider || a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return { companyId: c.companyId };
  } catch {
    return null;
  }
}
