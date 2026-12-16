import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runCrmSync } from "@/lib/crm/service";
import { runSync } from "@/lib/sync/service";
import { ConnectorError } from "@/lib/sync/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 16) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * Scheduled sync. Called by Vercel Schedules (see vercel.json) with
 * `Authorization: Bearer CRON_SECRET`. Pulls the last 7 days for every ad
 * account that has sync turned on, then the customers of every linked Monday board.
 */
async function handle(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const deadline = Date.now() + 250_000;
  const body: Record<string, unknown> = {};
  try {
    // Ads get about two thirds of the time; Monday the rest.
    const out = await runSync({ trigger: "schedule", actor: "schedule", deadline: Date.now() + 160_000 });
    const failed = out.results.filter((r) => r.status === "failed");
    body.ads = {
      range: out.range,
      accounts: out.results.length,
      failed: failed.map((f) => ({ account: f.accountName, error: f.error })),
      inserted: out.results.reduce((s, r) => s + r.inserted, 0),
      updated: out.results.reduce((s, r) => s + r.updated, 0),
      remaining: out.remaining,
      busy: out.busy,
    };
  } catch (e) {
    if (!(e instanceof ConnectorError)) console.error("[cron/sync] ads", e);
    body.ads = { error: e instanceof ConnectorError ? e.message : "unexpected" };
  }
  try {
    const crm = await runCrmSync({ actor: "schedule", deadline });
    body.crm = {
      boards: crm.results.length,
      failed: crm.results.filter((r) => r.status === "failed").map((r) => ({ board: r.name, error: r.error })),
      inserted: crm.results.reduce((s, r) => s + r.inserted, 0),
      updated: crm.results.reduce((s, r) => s + r.updated, 0),
      remaining: crm.remaining,
      busy: crm.busy,
    };
  } catch (e) {
    if (!(e instanceof ConnectorError)) console.error("[cron/sync] crm", e);
    body.crm = { error: e instanceof ConnectorError ? e.message : "unexpected" };
  }
  return NextResponse.json(body);
}

export const GET = handle;
export const POST = handle;
