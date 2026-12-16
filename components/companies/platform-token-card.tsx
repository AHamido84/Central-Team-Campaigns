"use client";
import { useState } from "react";
import { CheckCircle2, KeyRound, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { removeCompanyTokenAction, saveCompanyTokenAction, testConnectionAction } from "@/lib/actions/sync";
import type { TokenStatus } from "@/lib/sync/credentials";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAction } from "@/components/forms/use-action";

type TestResult = { name: string; accounts: { id: string; name: string; currency: string; timezone: string }[] };

function TokenDialog({ companyId, provider, label, replace }: { companyId: string; provider: string; label: string; replace: boolean }) {
  const t = useTranslations("tokens");
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const { pending, run } = useAction();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setValue("");
      }}
    >
      <DialogTrigger asChild>
        <Button variant={replace ? "outline" : "default"}><KeyRound />{replace ? t("replace") : t("add")}</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle", { name: label })}</DialogTitle>
          <DialogDescription>{t("dialogBody")}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => saveCompanyTokenAction(provider, companyId, value), {
              success: false,
              onSuccess: (d) => {
                toast.success(t("saved", { name: d.name, n: d.accounts }));
                setOpen(false);
                setValue("");
              },
            });
          }}
        >
          <Field label={t("token")} htmlFor="tok" required hint={t("tokenHint")}>
            <Input id="tok" type="password" dir="ltr" autoComplete="off" spellCheck={false} className="num" value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><ShieldCheck className="size-3" />{t("encrypted")}</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" disabled={pending || value.trim().length < 20}>{pending ? t("checking") : t("checkAndSave")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A company's token for one platform: status for everyone, add / replace / test / remove for Admin. */
export function PlatformTokenCard({
  companyId,
  provider,
  label,
  status,
  canEdit,
  linkedAccountIds,
}: {
  companyId: string;
  provider: string;
  label: string;
  status: TokenStatus | null;
  canEdit: boolean;
  linkedAccountIds: string[];
}) {
  const t = useTranslations("tokens");
  const locale = useLocale();
  const { pending, run } = useAction();
  const [test, setTest] = useState<TestResult | null>(null);
  const linked = new Set(linkedAccountIds.map((id) => id.replace(/^act_/i, "")));
  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(iso));
  const has = !!status;
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start gap-4">
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-accent/15 text-brand-primary dark:text-brand-accent"><KeyRound className="size-5" /></div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{t("title", { name: label })}</p>
            {!has ? (
              <Badge variant="muted"><XCircle className="size-3" />{t("none")}</Badge>
            ) : status.readable ? (
              <Badge variant="success"><CheckCircle2 className="size-3" />{t("set")}</Badge>
            ) : (
              <Badge variant="destructive"><XCircle className="size-3" />{t("unreadable")}</Badge>
            )}
            {has && <span className="num text-sm text-muted-foreground" dir="ltr">{status.hint}</span>}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{has ? t("updated", { at: time(status.updated_at), by: status.updated_by }) : t("noneBody")}</p>
          {has && !status.readable && <p className="mt-1 text-sm text-destructive">{t("unreadableBody")}</p>}
          {!canEdit && <p className="mt-1 text-xs text-muted-foreground">{t("adminOnly")}</p>}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {has && status.readable && (
              <Button variant="outline" disabled={pending} onClick={() => run(() => testConnectionAction(provider, companyId), { success: t("testOk"), onSuccess: setTest })}>
                {t("test")}
              </Button>
            )}
            <TokenDialog companyId={companyId} provider={provider} label={label} replace={has} />
            {has && (
              <ConfirmButton variant="ghost" size="icon" aria-label={t("remove")} message={t("removeConfirm")} onConfirm={() => run(() => removeCompanyTokenAction(provider, companyId), { success: t("removed") })}>
                <Trash2 className="text-destructive" />
              </ConfirmButton>
            )}
          </div>
        )}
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
  );
}
