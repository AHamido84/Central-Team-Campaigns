import { NextResponse, type NextRequest } from "next/server";
import { logActivity } from "@/lib/activity";
import { authorize } from "@/lib/auth/session";
import { connContext, saveCompanyToken } from "@/lib/sync/credentials";
import { OAUTH_COOKIE, readState, redirectUri } from "@/lib/sync/oauth";
import { connectorByKey } from "@/lib/sync/registry";
import { ConnectorError } from "@/lib/sync/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The platform sends the Admin back here with a code. We swap it, test it, and save it encrypted. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const sp = req.nextUrl.searchParams;
  const state = readState(req.cookies.get(OAUTH_COOKIE)?.value, sp.get("state"), provider);
  const done = (companyId: string, q: string) => {
    const res = NextResponse.redirect(new URL(companyId ? `/companies/${encodeURIComponent(companyId)}?tab=accounts&provider=${provider}&${q}` : "/companies", req.nextUrl));
    res.cookies.delete({ name: OAUTH_COOKIE, path: "/api/oauth" });
    return res;
  };
  if (!state) return done("", "");
  let user;
  try {
    user = await authorize("settings:manage");
  } catch {
    return NextResponse.redirect(new URL("/forbidden", req.nextUrl));
  }
  const denied = sp.get("error");
  if (denied) return done(state.companyId, `oauthError=denied`);
  // TikTok sends auth_code; the others send code.
  const code = sp.get("code") || sp.get("auth_code") || "";
  const c = connectorByKey(provider);
  if (!c?.exchangeCode || !code) return done(state.companyId, "oauthError=notFound");
  try {
    const base = await connContext(provider, state.companyId);
    const value = await c.exchangeCode(base.app, code, redirectUri(provider, req.nextUrl.origin));
    const ctx = { ...base, token: value, save: undefined };
    const info = await c.testConnection(ctx);
    await saveCompanyToken(provider, state.companyId, value, user.email, info.name);
    await logActivity(user.email, "update", "Secret", state.companyId, { provider, owner: info.name, accounts: info.accounts.length });
    return done(state.companyId, `connected=${info.accounts.length}`);
  } catch (e) {
    if (!(e instanceof ConnectorError)) console.error("[oauth callback]", provider, e);
    return done(state.companyId, `oauthError=${encodeURIComponent(e instanceof ConnectorError ? e.message : "unexpected")}`);
  }
}
