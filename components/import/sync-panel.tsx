"use client";
import { useState } from "react";
import { AlertTriangle, CheckCircle2, DatabaseZap, PlugZap, RefreshCw, XCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { setAccountSyncAction, syncNowAction, testConnectionAction, upgradeSheetAction, type SyncSummary } from "@/lib/actions/sync";
import type { SyncPageData } from "@/lib/data/sync";
import { formatNumber } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PlatformBadge } from "@/components/platforms/platform-badge";
import { useAction, useErrorText } from "@/components/forms/use-action";

function useTime() {
  const locale = useLocale();
  return (iso: string) =>
    iso ? new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(iso)) : "—";
}

function StatusBadge({ status }: { status: string }) {
  const t = useTranslations("sync.status");
  if (!status) return <Badge variant="muted">{t("never")}</Badge>;
  const v = status === "success" ? "success" : status === "failed" ? "destructive" : status === "partial" ? "warning" : "muted";
  return <Badge variant={v}>{t.has(status) ? t(status) : status}</Badge>;
}

function summaryText(t: ReturnType<typeof useTranslations>, s: SyncSummary, locale: string) {
  const sum = (k: "inserted" | "updated" | "unchanged") => formatNumber(s.results.reduce((n, r) => n + r[k], 0), locale);
  const failed = s.results.filter((r) => r.status === "failed").length;
  return t("done", { accounts: s.results.length, inserted: sum("inserted"), updated: sum("updated"), unchanged: sum("unchanged"), failed });
}

export function SyncPanel({ accounts, runs, providers, isAdmin, gaps, defaultRange, cronConfigured }: SyncPageData) {
  const t = useTranslations("sync");
  const locale = useLocale();
  const time = useTime();
  const errorText = useErrorText();
  const { pending, run } = useAction();
  const [range, setRange] = useState(defaultRange);
  const [test, setTest] = useState<{ name: string; accounts: { id: string; name: string; currency: string; timezone: string }[] } | null>(null);
  const linked = new Set(accounts.map((a) => a.external_account_id.replace(/^act_/i, "")));
  const syncable = accounts.filter((a) => a.connector);

  const syncNow = (opts: { accountIds?: string[]; backfill?: boolean }) =>
    run(() => syncNowAction({ accountIds: opts.accountIds, range: opts.backfill ? range : undefined }), {
      success: false,
      onSuccess: (s) => {
        if (s.busy.length) toast.warning(t("busy"));
        else if (!s.results.length) toast.warning(t("nothingToSync"));
        else {
          const failed = s.results.filter((r) => r.status === "failed");
          (failed.length ? toast.warning : toast.success)(summaryText(t, s, locale));
          for (const f of failed) toast.error(`${f.accountName}: ${errorText(f.error)}`);
          if (s.remaining) toast.info(t("remaining", { n: s.remaining }));
        }
      },
    });

  return (
    <div className="space-y-6">
      {isAdmin && gaps.length > 0 && (
        <Card className="flex flex-col gap-3 border-warning/40 p-5 sm:flex-row sm:items-center">
          <DatabaseZap className="size-6 shrink-0 text-warning" />
          <div className="flex-1">
            <p className="font-semibold">{t("gapsTitle")}</p>
            <p className="text-sm text-muted-foreground">{t("gapsBody")}</p>
            <p className="num mt-1 text-xs text-muted-foreground" dir="ltr">{gaps.join(" · ")}</p>
          </div>
          <Button disabled={pending} onClick={() => run(() => upgradeSheetAction(), { success: t("gapsFixed") })}>{t("gapsFix")}</Button>
        </Card>
      )}

      {providers.map((p) => (
        <Card key={p.key} className="p-5">
          <div className="flex flex-wrap items-start gap-4">
            <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-accent/15 text-brand-primary dark:text-brand-accent"><PlugZap className="size-5" /></div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-semibold">{t("providerTitle", { name: p.label })}</p>
                {p.configured ? (
                  <Badge variant="success"><CheckCircle2 className="size-3" />{t("configured")}</Badge>
                ) : (
                  <Badge variant="destructive"><XCircle className="size-3" />{t("notConfigured")}</Badge>
                )}
                {p.running && <Badge variant="accent">{t("running")}</Badge>}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("lastSync")}: <span className="num">{time(p.last_sync_at)}</span> {p.last_status && <StatusBadge status={p.last_status} />}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">{t("scheduleNote")}</p>
              {!p.configured && isAdmin && <p className="mt-2 text-sm text-warning">{t("tokenHelp", { keys: p.envKeys.join(", ") })}</p>}
              {isAdmin && !cronConfigured && <p className="mt-2 text-sm text-warning">{t("cronHelp")}</p>}
              {p.last_error &&
                p.last_error.split(" | ").map((item) => {
                  const i = item.indexOf(": ");
                  return (
                    <p key={item} className="mt-2 text-sm text-destructive" dir="auto">
                      {i > 0 ? `${item.slice(0, i)}: ${errorText(item.slice(i + 2))}` : errorText(item)}
                    </p>
                  );
                })}
            </div>
            <div className="flex flex-wrap gap-2">
              {isAdmin && (
                <Button variant="outline" disabled={pending || !p.configured} onClick={() => run(() => testConnectionAction(p.key), { success: t("testOk"), onSuccess: setTest })}>
                  {t("test")}
                </Button>
              )}
              <Button disabled={pending || !p.configured} onClick={() => syncNow({})}>
                <RefreshCw className={pending ? "animate-spin" : ""} />
                {pending ? t("syncing") : t("syncNow")}
              </Button>
            </div>
          </div>

          {test && (
            <div className="mt-4 rounded-lg bg-muted/50 p-4 text-sm">
              <p>{t("testResult", { name: test.name, n: test.accounts.length })}</p>
              <ul className="mt-2 space-y-1">
                {test.accounts.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-2">
                    <span className="num" dir="ltr">{a.id}</span>
                    <span>{a.name}</span>
                    <span className="num text-xs text-muted-foreground" dir="ltr">{a.currency} · {a.timezone}</span>
                    {linked.has(a.id.replace(/^act_/i, "")) ? <Badge variant="success">{t("linked")}</Badge> : <Badge variant="muted">{t("notLinked")}</Badge>}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">{t("linkHelp")}</p>
            </div>
          )}
        </Card>
      ))}

      <Card>
        <div className="p-5 pb-3">
          <h3 className="font-semibold">{t("accountsTitle")}</h3>
          <p className="text-sm text-muted-foreground">{t("accountsBody")}</p>
        </div>
        {accounts.length === 0 ? (
          <EmptyState icon={PlugZap} title={t("noAccounts")} body={t("noAccountsBody")} />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>{t("account")}</TH>
                <TH>{t("company")}</TH>
                <TH>{t("autoSync")}</TH>
                <TH>{t("lastRun")}</TH>
                <TH />
              </TR>
            </THead>
            <TBody>
              {accounts.map((a) => (
                <TR key={a.id}>
                  <TD>
                    <p className="font-medium">{a.account_name}</p>
                    <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                      <PlatformBadge name={a.platform_name} />
                      <span className="num" dir="ltr">{a.external_account_id || "—"}</span>
                    </div>
                  </TD>
                  <TD>{a.company_name}</TD>
                  <TD>
                    {!a.connector ? (
                      <span className="text-xs text-muted-foreground">{t("noConnector")}</span>
                    ) : !a.external_account_id ? (
                      <span className="text-xs text-warning">{t("missingId")}</span>
                    ) : (
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={a.sync_enabled}
                          disabled={pending || !a.can_manage}
                          onCheckedChange={(v) => run(() => setAccountSyncAction(a.id, !!v), { success: v ? t("enabled") : t("disabled") })}
                        />
                        {a.sync_enabled ? t("on") : t("off")}
                      </label>
                    )}
                  </TD>
                  <TD>
                    <div className="flex flex-col gap-1">
                      <span className="num text-xs text-muted-foreground">{time(a.last_run_at)}</span>
                      {a.last_status && <StatusBadge status={a.last_status} />}
                      {a.last_error && <span className="text-xs text-destructive">{errorText(a.last_error)}</span>}
                    </div>
                  </TD>
                  <TD>
                    {a.connector && a.external_account_id && (
                      <Button variant="ghost" size="sm" disabled={pending} onClick={() => syncNow({ accountIds: [a.id] })}>
                        <RefreshCw />
                        {t("syncOne")}
                      </Button>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>

      {syncable.length > 0 && (
        <Card className="p-5">
          <h3 className="font-semibold">{t("backfillTitle")}</h3>
          <p className="text-sm text-muted-foreground">{t("backfillBody")}</p>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <Field label={t("from")} htmlFor="bf_from">
              <Input id="bf_from" type="date" dir="ltr" value={range.since} onChange={(e) => setRange((r) => ({ ...r, since: e.target.value }))} />
            </Field>
            <Field label={t("to")} htmlFor="bf_to">
              <Input id="bf_to" type="date" dir="ltr" value={range.until} onChange={(e) => setRange((r) => ({ ...r, until: e.target.value }))} />
            </Field>
            <Button variant="outline" disabled={pending} onClick={() => syncNow({ backfill: true })}>
              {pending ? t("syncing") : t("backfillRun")}
            </Button>
          </div>
          <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground"><AlertTriangle className="size-3" />{t("backfillNote")}</p>
        </Card>
      )}

      <Card>
        <div className="p-5 pb-3">
          <h3 className="font-semibold">{t("runsTitle")}</h3>
          <p className="text-sm text-muted-foreground">{t("runsBody")}</p>
        </div>
        {runs.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted-foreground">{t("noRuns")}</p>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>{t("at")}</TH>
                <TH>{t("account")}</TH>
                <TH>{t("trigger")}</TH>
                <TH>{t("range")}</TH>
                <TH>{t("inserted")}</TH>
                <TH>{t("updated")}</TH>
                <TH>{t("statusCol")}</TH>
              </TR>
            </THead>
            <TBody>
              {runs.map((r) => (
                <TR key={r.id}>
                  <TD className="num text-muted-foreground">{time(r.started_at)}</TD>
                  <TD>
                    <p>{r.account_name}</p>
                    <p className="text-xs text-muted-foreground">{r.company_name}</p>
                  </TD>
                  <TD>{t(`triggers.${r.trigger}`)}</TD>
                  <TD><span dir="ltr" className="num text-xs">{r.date_from} → {r.date_to}</span></TD>
                  <TD className="num text-success">{formatNumber(r.rows_inserted, locale)}</TD>
                  <TD className="num">{formatNumber(r.rows_updated, locale)}</TD>
                  <TD>
                    <StatusBadge status={r.status} />
                    {r.error && <p className="mt-1 max-w-64 text-xs text-destructive">{errorText(r.error)}</p>}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
