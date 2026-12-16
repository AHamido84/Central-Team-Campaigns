"use client";
import { useState } from "react";
import { CheckCircle2, KeyRound, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { removeMondayTokenAction, saveMondayTokenAction, testMondayAction } from "@/lib/actions/crm";
import type { TokenStatus } from "@/lib/sync/credentials";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAction } from "@/components/forms/use-action";

/** The Monday API token: one for the whole account, Admin only, stored encrypted. */
export function MondayTokenCard({ status }: { status: TokenStatus | null }) {
  const t = useTranslations("crm.token");
  const locale = useLocale();
  const { pending, run } = useAction();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const has = !!status;
  const time = (iso: string) => new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" }).format(new Date(iso));
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start gap-4">
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-accent/15 text-brand-primary dark:text-brand-accent"><KeyRound className="size-5" /></div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{t("title")}</p>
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
          <ol className="mt-3 list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
            <li>{t("step1")}</li>
            <li>{t("step2")}</li>
            <li>{t("step3")}</li>
          </ol>
        </div>
        <div className="flex flex-wrap gap-2">
          {has && status.readable && (
            <Button variant="outline" disabled={pending} onClick={() => run(() => testMondayAction(), { success: false, onSuccess: (d) => toast.success(t("testOk", { name: d.name, account: d.account, n: d.boards })) })}>
              {t("test")}
            </Button>
          )}
          <Dialog
            open={open}
            onOpenChange={(o) => {
              setOpen(o);
              if (!o) setValue("");
            }}
          >
            <DialogTrigger asChild>
              <Button variant={has ? "outline" : "default"}><KeyRound />{has ? t("replace") : t("add")}</Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>{t("title")}</DialogTitle>
                <DialogDescription>{t("dialogBody")}</DialogDescription>
              </DialogHeader>
              <form
                noValidate
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  run(() => saveMondayTokenAction(value), {
                    success: false,
                    onSuccess: (d) => {
                      toast.success(t("saved", { name: d.name, account: d.account }));
                      setOpen(false);
                      setValue("");
                    },
                  });
                }}
              >
                <Field label={t("token")} htmlFor="monday-tok" required>
                  <Input id="monday-tok" type="password" dir="ltr" autoComplete="off" spellCheck={false} className="num" value={value} onChange={(e) => setValue(e.target.value)} />
                </Field>
                <p className="flex items-center gap-1 text-xs text-muted-foreground"><ShieldCheck className="size-3" />{t("encrypted")}</p>
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("cancel")}</Button>
                  <Button type="submit" disabled={pending || value.trim().length < 20}>{pending ? t("checking") : t("checkAndSave")}</Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
          {has && (
            <ConfirmButton variant="ghost" size="icon" aria-label={t("remove")} message={t("removeConfirm")} onConfirm={() => run(() => removeMondayTokenAction(), { success: t("removed") })}>
              <Trash2 className="text-destructive" />
            </ConfirmButton>
          )}
        </div>
      </div>
    </Card>
  );
}
