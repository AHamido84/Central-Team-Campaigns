"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Link2, Pencil, RefreshCw, Search, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { crmSyncNowAction, mondayBoardsAction, removeBoardAction } from "@/lib/actions/crm";
import type { MondayBoardInfo } from "@/lib/crm/monday";
import type { CrmBoardsData } from "@/lib/data/crm";
import { formatNumber } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { useAction, useErrorText } from "@/components/forms/use-action";
import { MappingDialog, type Mapping } from "./mapping-dialog";
import { SheetGapsBanner } from "./sheet-gaps-banner";

function BoardPicker({ open, onOpenChange, linked, onPick }: { open: boolean; onOpenChange: (o: boolean) => void; linked: Set<string>; onPick: (b: MondayBoardInfo) => void }) {
  const t = useTranslations("crm.boards");
  const locale = useLocale();
  const errorText = useErrorText();
  const [boards, setBoards] = useState<MondayBoardInfo[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const [attempt, setAttempt] = useState(0);

  // Load when the dialog opens. The dialog is opened from outside, so this can't hang off onOpenChange.
  useEffect(() => {
    if (!open || boards) return;
    let alive = true;
    setLoading(true);
    setError("");
    mondayBoardsAction()
      .then((res) => {
        if (!alive) return;
        if (res.ok) setBoards(res.data);
        else setError(res.error);
      })
      .catch(() => alive && setError("network"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [open, boards, attempt]);

  const list = (boards ?? []).filter((b) => !q || `${b.name} ${b.workspace}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("pickTitle")}</DialogTitle>
          <DialogDescription>{t("pickBody")}</DialogDescription>
        </DialogHeader>
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchBoards")} className="ps-9" />
        </div>
        {error ? (
          <div className="space-y-3 py-4 text-center text-sm">
            <p className="text-destructive">{errorText(error)}</p>
            <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>{t("retry")}</Button>
          </div>
        ) : loading || !boards ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("loadingBoards")}</p>
        ) : (
          <ul className="max-h-[55dvh] divide-y overflow-y-auto rounded-lg border">
            {list.map((b) => (
              <li key={b.id}>
                <button type="button" disabled={linked.has(b.id)} onClick={() => onPick(b)} className="flex w-full items-center gap-3 px-3 py-2.5 text-start hover:bg-muted/60 disabled:opacity-50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{b.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{b.workspace}</span>
                  </span>
                  <span className="num text-xs text-muted-foreground">{t("items", { n: formatNumber(b.items_count, locale) })}</span>
                  {linked.has(b.id) && <Badge variant="success">{t("linked")}</Badge>}
                </button>
              </li>
            ))}
            {boards && !list.length && <li className="px-3 py-6 text-center text-sm text-muted-foreground">{t("noBoards")}</li>}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function BoardsPanel({ data }: { data: CrmBoardsData }) {
  const t = useTranslations("crm.boards");
  const tc = useTranslations("crm");
  const locale = useLocale();
  const errorText = useErrorText();
  const { pending, run } = useAction();
  const [picker, setPicker] = useState(false);
  const [editing, setEditing] = useState<{ boardId: string; initial?: Mapping } | null>(null);
  const linked = new Set(data.boards.map((b) => b.board_id));
  const time = (iso: string) =>
    iso ? new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(iso)) : "—";

  return (
    <div className="space-y-6">
      {data.isAdmin && <SheetGapsBanner gaps={data.gaps} />}

      {!data.hasToken ? (
        <EmptyState
          icon={Link2}
          title={tc("setupTitle")}
          body={tc("setupToken")}
          action={data.isAdmin ? <Button asChild><Link href="/crm/settings">{tc("goSettings")}</Link></Button> : undefined}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="me-auto text-sm text-muted-foreground">{t("intro")}</p>
            {data.boards.length > 0 && (
              <Button variant="outline" disabled={pending} onClick={() => run(() => crmSyncNowAction(), { success: false, onSuccess: (s) => (s.busy ? toast.warning(tc("busy")) : toast.success(tc("synced", { boards: s.results.length, inserted: s.results.reduce((n, r) => n + r.inserted, 0), updated: s.results.reduce((n, r) => n + r.updated, 0) }))) })}>
                <RefreshCw className={pending ? "animate-spin" : ""} />
                {tc("syncNow")}
              </Button>
            )}
            <Button onClick={() => setPicker(true)}><Link2 />{t("link")}</Button>
          </div>

          {data.boards.length === 0 ? (
            <EmptyState icon={Link2} title={t("emptyTitle")} body={t("emptyBody")} />
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {data.boards.map((b) => (
                <Card key={b.id} className="p-5">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{b.board_name}</p>
                      <p className="truncate text-xs text-muted-foreground">{b.workspace_name} · {b.company}</p>
                    </div>
                    <Button size="icon" variant="ghost" aria-label={t("edit")} onClick={() => setEditing({ boardId: b.board_id, initial: { ...b, contacted_rule: b.contacted, sale_rule: b.sale } })}>
                      <Pencil />
                    </Button>
                    <ConfirmButton size="icon" variant="ghost" aria-label={t("remove")} message={t("removeConfirm", { name: b.board_name })} onConfirm={() => run(() => removeBoardAction(b.board_id), { success: t("removed") })}>
                      <Trash2 className="text-destructive" />
                    </ConfirmButton>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2 text-xs">
                    <Badge variant="muted">{t("customers", { n: formatNumber(b.customers, locale) })}</Badge>
                    <Badge variant={b.phone_column ? "muted" : "warning"}>{b.phone_column ? t("phoneSet") : t("phoneMissing")}</Badge>
                    <Badge variant={b.contacted.kind === "none" ? "warning" : "muted"}>{tc("states.contacted")}: {t(`ruleShort.${b.contacted.kind}`)}</Badge>
                    <Badge variant={b.sale.kind === "none" ? "warning" : "muted"}>{tc("states.sold")}: {t(`ruleShort.${b.sale.kind}`)}</Badge>
                  </div>
                  <p className="mt-3 text-xs text-muted-foreground">
                    {tc("lastSync")}: <span className="num">{time(b.last_sync_at)}</span>
                    {b.last_status === "failed" && <span className="ms-2 text-destructive">{errorText(b.last_error)}</span>}
                    {b.last_status === "partial" && <span className="ms-2 text-warning">{t("partial")}</span>}
                  </p>
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      <BoardPicker
        open={picker}
        onOpenChange={setPicker}
        linked={linked}
        onPick={(b) => {
          setPicker(false);
          setEditing({ boardId: b.id });
        }}
      />
      {editing && (
        <MappingDialog key={editing.boardId} boardId={editing.boardId} initial={editing.initial} companies={data.companies} open onOpenChange={(o) => !o && setEditing(null)} />
      )}
    </div>
  );
}
