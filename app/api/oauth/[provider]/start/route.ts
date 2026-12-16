import { NextResponse, type NextRequest } from "next/server";
import { authorize } from "@/lib/auth/session";
import { getById } from "@/lib/sheets";
import { appCredentials } from "@/lib/sync/credentials";
import { newState, OAUTH_COOKIE, redirectUri } from "@/lib/sync/oauth";
import { connectorByKey } from "@/lib/sync/registry";
import { ConnectorError } from "@/lib/sync/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "Connect account" on a company page: sends the Admin to the platform's sign-in. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const companyId = req.nextUrl.searchParams.get("company") ?? "";
  const back = (q: string) => NextResponse.redirect(new URL(`/companies/${encodeURIComponent(companyId)}?tab=accounts&${q}`, req.nextUrl));
  try {
    await authorize("settings:manage");
  } catch {
    return NextResponse.redirect(new URL("/forbidden", req.nextUrl));
  }
  const c = connectorByKey(provider);
  if (!c || c.auth !== "oauth" || !c.authorizeUrl || !(await getById("Companies", companyId))) return back("oauthError=notFound");
  try {
    const { nonce, cookie } = newState(provider, companyId);
    const url = c.authorizeUrl(await appCredentials(provider), redirectUri(provider, req.nextUrl.origin), nonce);
    const res = NextResponse.redirect(url);
    res.cookies.set(OAUTH_COOKIE, cookie, { httpOnly: true, secure: req.nextUrl.protocol === "https:", sameSite: "lax", path: "/api/oauth", maxAge: 600 });
    return res;
  } catch (e) {
    return back(`oauthError=${encodeURIComponent(e instanceof ConnectorError ? e.message : "unexpected")}&provider=${provider}`);
  }
}
