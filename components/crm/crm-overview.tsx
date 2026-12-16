"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowDownRight, ArrowUpRight, ExternalLink, RefreshCw, Search, UsersRound } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { crmSyncNowAction } from "@/lib/actions/crm";
import type { CrmCounts, CrmPageData } from "@/lib/data/crm";
import { formatCurrency, formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { FilterBar } from "@/components/dashboard/filter-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { useAction, useErrorText } from "@/components/forms/use-action";
import { CrmDailyChart } from "./crm-chart";

type KpiKey = "customers" | "contacted" | "contactRate" | "sold" | "conversion" | "amount";
const rate = (a: number, b: number) => (b > 0 ? a / b : null);
function kpiValue(c: CrmCounts, k: KpiKey): number | null {
  if (k === "contactRate") return rate(c.contacted, c.customers);
  if (k === "conversion") return rate(c.sold, c.customers);
  return c[k];
}

function Kpis({ totals, prev, currency }: { totals: CrmCounts; prev: CrmCounts | null; currency: string }) {
  const t = useTranslations("crm.kpi");
  const locale = useLocale();
  const keys: KpiKey[] = ["customers", "contacted", "contactRate", "sold", "conversion", "amount"];
  const fmt = (k: KpiKey, v: number | null) => (v === null ? "—" : k === "contactRate" || k === "conversion" ? formatPercent(v, locale) : k === "amount" ? formatCurrency(v, currency, locale, 0) : formatNumber(v, locale));
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {keys.map((k) => {
        const v = kpiValue(totals, k);
        const p = prev ? kpiValue(prev, k) : null;
        const change = v !== null && p ? (v - p) / p : null;
        return (
          <Card key={k} className="p-4">
            <p className="truncate text-xs text-muted-foreground">{t(k)}</p>
            <p className="num mt-1.5 truncate text-xl font-semibold">{fmt(k, v)}</p>
            <div className="mt-2 flex min-h-5 items-center gap-1.5">
              {change !== null && Math.abs(change) >= 0.005 && (
                <span className={cn("inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-medium", change > 0 ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive")}>
                  {change > 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
                  <span className="num" dir="ltr">{(change > 0 ? "+" : "") + formatPercent(change, locale)}</span>
                </span>
              )}
              {p !== null && <span className="num truncate text-[11px] text-muted-foreground">{fmt(k, p)}</span>}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function Breakdown({ title, rows, currency, empty }: { title: string; rows: (CrmCounts & { id: string; name: string })[]; currency: string; empty: string }) {
  const t = useTranslations("crm");
  const locale = useLocale();
  return (
    <Card className="p-5">
      <p className="mb-3 font-semibold">{title}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noData")}</p>
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <THead>
              <TR>
                <TH />
                <TH className="text-end">{t("kpi.customers")}</TH>
                <TH className="text-end">{t("kpi.contacted")}</TH>
                <TH className="text-end">{t("kpi.sold")}</TH>
                <TH className="text-end">{t("kpi.conversion")}</TH>
                <TH className="text-end">{t("kpi.amount")}</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id || "_"}>
                  <TD className="max-w-56 truncate font-medium" title={r.name}>{r.name || <span className="text-muted-foreground">{empty}</span>}</TD>
                  <TD className="num text-end">{formatNumber(r.customers, locale)}</TD>
                  <TD className="num text-end">{formatNumber(r.contacted, locale)}</TD>
                  <TD className="num text-end">{formatNumber(r.sold, locale)}</TD>
                  <TD className="num text-end">{r.customers ? formatPercent(r.sold / r.customers, locale) : "—"}</TD>
                  <TD className="num text-end">{r.amount ? formatCurrency(r.amount, currency, locale, 0) : "—"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </Card>
  );
}

export function CrmOverview({ data, canManage, currency }: { data: CrmPageData; canManage: boolean; currency: string }) {
  const t = useTranslations("crm");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const errorText = useErrorText();
  const [nav, start] = useTransition();
  const { pending, run } = useAction();
  const [q, setQ] = useState(data.q);

  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!("page" in patch)) next.delete("page");
    start(() => router.replace(`${pathname}?${next}`, { scroll: false }));
  };

  if (!data.setup.token || !data.setup.boards) {
    return (
      <EmptyState
        icon={UsersRound}
        title={t("setupTitle")}
        body={!data.setup.token ? t("setupToken") : t("setupBoards")}
        action={
          canManage ? (
            <Button asChild>
              <Link href={!data.setup.token ? "/crm/settings" : "/crm/boards"}>{!data.setup.token ? t("goSettings") : t("goBoards")}</Link>
            </Button>
          ) : undefined
        }
      />
    );
  }

  const time = data.lastSync.at
    ? new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(data.lastSync.at))
    : "—";

  return (
    <div className="space-y-6">
      <FilterBar filters={data.filters} options={{ companies: data.options.companies, platforms: [], buyers: [] }} minimal keep={["board"]} />

      <div className="flex flex-wrap items-center gap-3">
        {data.options.boards.length > 1 && (
          <Select aria-label={t("board")} value={data.board} onChange={(e) => set({ board: e.target.value })} className="h-9 w-56">
            <option value="">{t("allBoards")}</option>
            {data.options.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        <p className="text-sm text-muted-foreground">
          {t("lastSync")}: <span className="num">{time}</span>
          {data.lastSync.status === "failed" && <Badge variant="destructive" className="ms-2">{t("syncFailed")}</Badge>}
        </p>
        {canManage && (
          <Button
            size="sm"
            variant="outline"
            className="ms-auto"
            disabled={pending}
            onClick={() =>
              run(() => crmSyncNowAction(), {
                success: false,
                onSuccess: (s) => {
                  if (s.busy) return toast.warning(t("busy"));
                  const failed = s.results.filter((r) => r.status === "failed");
                  (failed.length ? toast.warning : toast.success)(
                    t("synced", { boards: s.results.length, inserted: s.results.reduce((n, r) => n + r.inserted, 0), updated: s.results.reduce((n, r) => n + r.updated, 0) }),
                  );
                  for (const f of failed) toast.error(`${f.name}: ${errorText(f.error)}`);
                },
              })
            }
          >
            <RefreshCw className={pending ? "animate-spin" : ""} />
            {pending ? t("syncing") : t("syncNow")}
          </Button>
        )}
      </div>
      {data.lastSync.error &&
        data.lastSync.error.split(" | ").map((item) => {
          const i = item.indexOf(": ");
          return (
            <p key={item} className="text-sm text-destructive" dir="auto">
              {i > 0 ? `${item.slice(0, i)}: ${errorText(item.slice(i + 2))}` : errorText(item)}
            </p>
          );
        })}

      <Kpis totals={data.totals} prev={data.prev} currency={currency} />

      <Card className="p-5">
        <p className="mb-1 font-semibold">{t("dailyTitle")}</p>
        <p className="mb-3 text-xs text-muted-foreground">{t("dailyBody")}</p>
        <CrmDailyChart data={data.daily} />
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Breakdown title={t("byCompany")} rows={data.byCompany} currency={currency} empty="—" />
        <Breakdown title={t("byBoard")} rows={data.byBoard} currency={currency} empty="—" />
        <Breakdown title={t("bySource")} rows={data.bySource} currency={currency} empty={t("noSource")} />
        <Breakdown title={t("byCampaign")} rows={data.byCampaign} currency={currency} empty={t("noCampaign")} />
      </div>

      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <p className="me-auto font-semibold">{t("listTitle", { n: formatNumber(data.total, locale) })}</p>
          <form
            className="relative"
            onSubmit={(e) => {
              e.preventDefault();
              set({ q });
            }}
          >
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("search")} className="h-9 w-60 ps-9" />
          </form>
          <Select aria-label={t("state")} value={data.state} onChange={(e) => set({ state: e.target.value })} className="h-9 w-44">
            <option value="">{t("states.all")}</option>
            {(["contacted", "notContacted", "sold", "notSold"] as const).map((s) => <option key={s} value={s}>{t(`states.${s}`)}</option>)}
          </Select>
        </div>
        {data.list.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t("noCustomers")}</p>
        ) : (
          <div className={cn("overflow-x-auto", nav && "opacity-60")}>
            <Table>
              <THead>
                <TR>
                  <TH>{t("col.name")}</TH>
                  <TH>{t("col.phone")}</TH>
                  <TH>{t("col.date")}</TH>
                  <TH>{t("col.company")}</TH>
                  <TH>{t("col.status")}</TH>
                  <TH>{t("col.result")}</TH>
                  <TH>{t("col.source")}</TH>
                  <TH>{t("col.campaign")}</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {data.list.map((c) => (
                  <TR key={c.id}>
                    <TD className="max-w-48 truncate font-medium" title={c.name}>{c.name}</TD>
                    <TD className="num" dir="ltr">{c.phone || "—"}</TD>
                    <TD className="num">{c.date}</TD>
                    <TD className="max-w-40 truncate" title={c.board}>{c.company}</TD>
                    <TD className="max-w-40 truncate" title={c.status}>{c.status || "—"}</TD>
                    <TD>
                      {c.sold ? (
                        <Badge variant="success">{t("states.sold")}{c.amount ? ` · ${formatCurrency(c.amount, currency, locale, 0)}` : ""}</Badge>
                      ) : c.contacted ? (
                        <Badge variant="accent">{t("states.contacted")}</Badge>
                      ) : (
                        <Badge variant="muted">{t("states.notContacted")}</Badge>
                      )}
                    </TD>
                    <TD className="max-w-32 truncate" title={c.source}>{c.source || "—"}</TD>
                    <TD className="max-w-48 truncate" title={c.campaign}>{c.campaign || "—"}</TD>
                    <TD>
                      <a href={`https://monday.com/boards/${c.board_id}/pulses/${c.item_id}`} target="_blank" rel="noreferrer" aria-label={t("openMonday")} className="text-muted-foreground hover:text-foreground">
                        <ExternalLink className="size-4" />
                      </a>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        )}
        {data.pages > 1 && (
          <div className="mt-4 flex items-center justify-center gap-3 text-sm">
            <Button size="sm" variant="outline" disabled={data.page <= 1 || nav} onClick={() => set({ page: String(data.page - 1) })}>{t("prev")}</Button>
            <span className="num text-muted-foreground">{data.page} / {data.pages}</span>
            <Button size="sm" variant="outline" disabled={data.page >= data.pages || nav} onClick={() => set({ page: String(data.page + 1) })}>{t("next")}</Button>
          </div>
        )}
        {!data.fullPhone && <p className="mt-3 text-xs text-muted-foreground">{t("phoneMasked")}</p>}
      </Card>
    </div>
  );
}
