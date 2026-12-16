import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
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
 * Scheduled sync of ad platform results. Called by Vercel Schedules (see
 * vercel.json) with `Authorization: Bearer CRON_SECRET`. Pulls the last 7
 * days for every ad account that has sync turned on.
 */
async function handle(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    const out = await runSync({ trigger: "schedule", actor: "schedule", deadline: Date.now() + 240_000 });
    const failed = out.results.filter((r) => r.status === "failed");
    return NextResponse.json({
      range: out.range,
      accounts: out.results.length,
      failed: failed.map((f) => ({ account: f.accountName, error: f.error })),
      inserted: out.results.reduce((s, r) => s + r.inserted, 0),
      updated: out.results.reduce((s, r) => s + r.updated, 0),
      remaining: out.remaining,
      busy: out.busy,
    });
  } catch (e) {
    if (e instanceof ConnectorError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error("[cron/sync]", e);
    return NextResponse.json({ error: "unexpected" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
