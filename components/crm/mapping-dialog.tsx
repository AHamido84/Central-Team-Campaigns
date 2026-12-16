"use client";
import { useEffect, useState } from "react";
import { Eye, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { mondayBoardAction, previewMappingAction, saveBoardMappingAction, type BoardMappingInput, type MappingPreview } from "@/lib/actions/crm";
import type { MondayBoardDetail, MondayColumn } from "@/lib/crm/monday";
import { formatCurrency, formatNumber } from "@/lib/format";
import type { CrmRule } from "@/types/entities";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useAction, useErrorText } from "@/components/forms/use-action";

type ColKey = "name_column" | "phone_column" | "date_column" | "status_column" | "source_column" | "campaign_column" | "lead_id_column" | "amount_column";
const COLS: ColKey[] = ["phone_column", "name_column", "date_column", "status_column", "source_column", "campaign_column", "lead_id_column", "amount_column"];

export type Mapping = Omit<BoardMappingInput, "contacted_rule" | "sale_rule"> & { contacted_rule: CrmRule; sale_rule: CrmRule };

/** First column that fits, so a new mapping starts with sensible picks the user only checks. */
function guess(cols: MondayColumn[], key: ColKey): string {
  const by = (types: string[], re?: RegExp) => cols.find((c) => types.includes(c.type) && (!re || re.test(c.title)))?.id ?? "";
  switch (key) {
    case "phone_column":
      return by(["phone"]) || by(["text"], /phone|mobile|جوال|موبايل|هاتف|رقم/i);
    case "date_column":
      return "";
    case "status_column":
      return by(["status"], /تواصل|حالة|status|stage|مرحلة/i) || by(["status"]);
    case "source_column":
      return by(["dropdown", "status", "text"], /source|مصدر/i);
    case "campaign_column":
      return by(["text", "dropdown", "long_text", "mirror", "board_relation"], /campaign|حملة|إعلان|اعلان/i);
    case "lead_id_column":
      return by(["text"], /lead|ليد/i);
    case "amount_column":
      return by(["numbers", "formula"], /amount|price|value|budget|مبلغ|قيمة|سعر|ميزانية/i);
    default:
      return "";
  }
}

function RuleEditor({ label, help, rule, onChange, board }: { label: string; help: string; rule: CrmRule; onChange: (r: CrmRule) => void; board: MondayBoardDetail }) {
  const t = useTranslations("crm.mapping");
  const col = board.columns.find((c) => c.id === rule.column);
  const values = rule.values ?? [];
  const toggle = (v: string) => onChange({ ...rule, values: values.includes(v) ? values.filter((x) => x !== v) : [...values, v] });
  return (
    <div className="space-y-3 rounded-xl border p-4">
      <div>
        <p className="font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{help}</p>
      </div>
      <Select value={rule.kind} onChange={(e) => onChange({ kind: e.target.value as CrmRule["kind"], column: "", values: [] })} aria-label={label}>
        {(["none", "group", "values", "notEmpty"] as const).map((k) => <option key={k} value={k}>{t(`kind.${k}`)}</option>)}
      </Select>
      {rule.kind === "group" && (
        <div className="flex flex-wrap gap-2">
          {board.groups.map((g) => (
            <label key={g.id} className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm">
              <input type="checkbox" className="size-4" checked={values.includes(g.id)} onChange={() => toggle(g.id)} />
              {g.title}
            </label>
          ))}
        </div>
      )}
      {(rule.kind === "values" || rule.kind === "notEmpty") && (
        <Select value={rule.column ?? ""} onChange={(e) => onChange({ ...rule, column: e.target.value, values: board.columns.find((c) => c.id === e.target.value)?.type === "checkbox" ? ["v"] : [] })} aria-label={t("column")}>
          <option value="">{t("pickColumn")}</option>
          {board.columns.map((c) => <option key={c.id} value={c.id}>{c.title} ({c.type})</option>)}
        </Select>
      )}
      {rule.kind === "values" && col && col.type !== "checkbox" && (
        col.labels.length ? (
          <div className="flex flex-wrap gap-2">
            {col.labels.map((l) => (
              <label key={l} className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm">
                <input type="checkbox" className="size-4" checked={values.includes(l)} onChange={() => toggle(l)} />
                {l}
              </label>
            ))}
          </div>
        ) : (
          <Input value={values.join("، ")} placeholder={t("valuesPlaceholder")} onChange={(e) => onChange({ ...rule, values: e.target.value.split(/[,،]/).map((s) => s.trim()).filter(Boolean) })} />
        )
      )}
      {rule.kind === "values" && col?.type === "checkbox" && <p className="text-xs text-muted-foreground">{t("checkboxHint")}</p>}
    </div>
  );
}

export function MappingDialog({
  boardId,
  initial,
  companies,
  open,
  onOpenChange,
}: {
  boardId: string;
  initial?: Mapping;
  companies: { id: string; name: string }[];
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations("crm.mapping");
  const tc = useTranslations("crm");
  const locale = useLocale();
  const errorText = useErrorText();
  const { pending, run } = useAction();
  const [board, setBoard] = useState<MondayBoardDetail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [m, setM] = useState<Mapping | null>(initial ?? null);
  const [preview, setPreview] = useState<MappingPreview | null>(null);

  useEffect(() => {
    if (!open || !boardId) return;
    let alive = true;
    setLoadError("");
    setPreview(null);
    mondayBoardAction(boardId).then((res) => {
      if (!alive) return;
      if (!res.ok) return setLoadError(res.error);
      const b = res.data;
      setBoard(b);
      setM(
        initial ?? {
          board_id: b.id,
          board_name: b.name,
          workspace_name: b.workspace,
          company_id: companies.length === 1 ? companies[0].id : "",
          ...(Object.fromEntries(COLS.map((k) => [k, guess(b.columns, k)])) as Record<ColKey, string>),
          contacted_rule: (() => {
            const s = b.columns.find((c) => c.type === "status" && /تواصل|contact/i.test(c.title));
            return s ? { kind: "values", column: s.id, values: [] } : { kind: "none", column: "", values: [] };
          })(),
          sale_rule: (() => {
            const g = b.groups.find((x) => /شراء|بيع|مباع|won|sold|closed|purchase/i.test(x.title));
            return g ? { kind: "group", column: "", values: [g.id] } : { kind: "none", column: "", values: [] };
          })(),
        },
      );
    });
    return () => {
      alive = false;
    };
    // Reload the board's columns each time the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, boardId]);

  const patch = (p: Partial<Mapping>) => {
    setM((x) => (x ? { ...x, ...p } : x));
    setPreview(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("title", { name: board?.name ?? initial?.board_name ?? "" })}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>
        {loadError ? (
          <p className="text-sm text-destructive">{errorText(loadError)}</p>
        ) : !board || !m ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t("loading")}</div>
        ) : (
          <div className="space-y-5">
            <Field label={t("company")} htmlFor="crm-company" required hint={t("companyHint")}>
              <Select id="crm-company" value={m.company_id} onChange={(e) => patch({ company_id: e.target.value })}>
                <option value="">{t("pickCompany")}</option>
                {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              {COLS.map((k) => (
                <Field key={k} label={t(`cols.${k}`)} htmlFor={`crm-${k}`} hint={t(`colsHint.${k}`)}>
                  <Select id={`crm-${k}`} value={m[k] ?? ""} onChange={(e) => patch({ [k]: e.target.value })}>
                    <option value="">{k === "name_column" ? t("itemName") : k === "date_column" ? t("createdAt") : "—"}</option>
                    {board.columns.map((c) => <option key={c.id} value={c.id}>{c.title} ({c.type})</option>)}
                  </Select>
                </Field>
              ))}
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <RuleEditor label={t("contactedRule")} help={t("contactedHelp")} rule={m.contacted_rule} onChange={(r) => patch({ contacted_rule: r })} board={board} />
              <RuleEditor label={t("saleRule")} help={t("saleHelp")} rule={m.sale_rule} onChange={(r) => patch({ sale_rule: r })} board={board} />
            </div>

            {preview && (
              <div className="rounded-xl bg-muted/50 p-4 text-sm">
                <p className="font-medium">{t("previewTitle", { n: preview.sampled, total: formatNumber(preview.total, locale) })}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Badge variant="muted">{t("withPhone", { n: preview.withPhone })}</Badge>
                  <Badge variant="accent">{tc("states.contacted")}: {preview.contacted}</Badge>
                  <Badge variant="success">{tc("states.sold")}: {preview.sold}</Badge>
                  {preview.amount > 0 && <Badge variant="success">{formatCurrency(preview.amount, "SAR", locale, 0)}</Badge>}
                </div>
                <ul className="mt-3 space-y-1">
                  {preview.samples.map((s, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{s.name}</span>
                      <span className="num text-xs text-muted-foreground" dir="ltr">{s.phone || "—"}</span>
                      <span className="num text-xs text-muted-foreground">{s.date}</span>
                      {s.status && <span className="text-xs">{s.status}</span>}
                      {s.sold ? <Badge variant="success">{tc("states.sold")}</Badge> : s.contacted ? <Badge variant="accent">{tc("states.contacted")}</Badge> : <Badge variant="muted">{tc("states.notContacted")}</Badge>}
                      {s.campaign && <span className="max-w-60 truncate text-xs text-muted-foreground">{s.campaign}</span>}
                    </li>
                  ))}
                </ul>
                {!m.phone_column && <p className="mt-2 text-warning">{t("noPhoneWarning")}</p>}
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => previewMappingAction(m), { success: false, onSuccess: setPreview })}>
                <Eye />
                {t("preview")}
              </Button>
              <Button
                type="button"
                disabled={pending || !m.company_id}
                onClick={() =>
                  run(() => saveBoardMappingAction(m), {
                    success: false,
                    onSuccess: ({ result }) => {
                      if (result?.status === "failed") toast.error(`${result.name}: ${errorText(result.error)}`);
                      else toast.success(t("saved", { n: result?.fetched ?? 0 }));
                      onOpenChange(false);
                    },
                  })
                }
              >
                {pending ? t("saving") : t("save")}
              </Button>
            </DialogFooter>
            <p className="text-xs text-muted-foreground">{t("readOnly")}</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
