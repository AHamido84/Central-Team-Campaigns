"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CheckCircle2, KeyRound, LogIn, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { removeCompanyTokenAction, saveCompanyTokenAction, testConnectionAction } from "@/lib/actions/sync";
import type { TokenStatus } from "@/lib/sync/credentials";
import type { CredentialField, TestResult } from "@/lib/sync/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAction, useErrorText } from "@/components/forms/use-action";

export interface PlatformConnection {
  key: string;
  label: string;
  auth: "token" | "oauth";
  tokenFields: CredentialField[] | null;
  /** The platform app's keys are saved (needed before Connect works). */
  appReady: boolean;
  status: TokenStatus | null;
}

function TokenDialog({ companyId, p, replace }: { companyId: string; p: PlatformConnection; replace: boolean }) {
  const t = useTranslations("tokens");
  const tf = useTranslations("adApps.fields");
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const { pending, run } = useAction();
  const fields = p.tokenFields ?? [{ key: "token", secret: true }];
  const ok = fields.every((f) => f.optional || (values[f.key] ?? "").trim().length >= 20);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setValues({});
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant={replace ? "outline" : "default"}><KeyRound />{replace ? t("replace") : t("add")}</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle", { name: p.label })}</DialogTitle>
          <DialogDescription>{t.has(`dialogBody_${p.key}`) ? t(`dialogBody_${p.key}`) : t("dialogBody")}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => saveCompanyTokenAction(p.key, companyId, p.tokenFields ? values : values.token ?? ""), {
              success: false,
              onSuccess: (d) => {
                toast.success(t("saved", { name: d.name, n: d.accounts }));
                setOpen(false);
                setValues({});
              },
            });
          }}
        >
          {fields.map((f) => (
            <Field key={f.key} label={f.key === "token" ? t("token") : tf(f.key)} htmlFor={`tok-${f.key}`} required={!f.optional} hint={f.key === "token" && p.key === "meta" ? t("tokenHint") : undefined}>
              <Input id={`tok-${f.key}`} type="password" dir="ltr" autoComplete="off" spellCheck={false} className="num" value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
            </Field>
          ))}
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><ShieldCheck className="size-3" />{t("encrypted")}</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>{t("cancel")}</Button>
            <Button type="submit" disabled={pending || !ok}>{pending ? t("checking") : t("checkAndSave")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Row({ companyId, p, canEdit, linked }: { companyId: string; p: PlatformConnection; canEdit: boolean; linked: Set<string> }) {
  const t = useTranslations("tokens");
  const locale = useLocale();
  const { pending, run } = useAction();
  const [test, setTest] = useState<TestResult | null>(null);
  const s = p.status;
  const time = (iso: string) => new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { dateStyle: "medium", timeZone: "Asia/Riyadh" }).format(new Date(iso));
  const norm = (id: string) => id.replace(/^act_/i, "").toLowerCase();
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{p.label}</p>
            {!s ? (
              <Badge variant="muted"><XCircle className="size-3" />{t("none")}</Badge>
            ) : s.readable ? (
              <Badge variant="success"><CheckCircle2 className="size-3" />{t("set")}</Badge>
            ) : (
              <Badge variant="destructive"><XCircle className="size-3" />{t("unreadable")}</Badge>
            )}
            {s && <span className="num truncate text-sm text-muted-foreground" dir="auto">{s.hint}</span>}
          </div>
          {s && <p className="mt-0.5 text-xs text-muted-foreground">{t("updated", { at: time(s.updated_at), by: s.updated_by })}</p>}
          {canEdit && p.auth === "oauth" && !p.appReady && (
            <p className="mt-1 text-xs text-warning">
              {t("appMissing")} <Link href="/settings/ad-platforms" className="underline">{t("appMissingLink")}</Link>
            </p>
          )}
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            {s?.readable && (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => run(() => testConnectionAction(p.key, companyId), { success: t("testOk"), onSuccess: setTest })}>
                {t("test")}
              </Button>
            )}
            {p.auth === "oauth" ? (
              <Button size="sm" variant={s ? "outline" : "default"} disabled={!p.appReady} asChild={p.appReady}>
                {p.appReady ? (
                  <a href={`/api/oauth/${p.key}/start?company=${encodeURIComponent(companyId)}`}><LogIn />{s ? t("reconnect") : t("connect")}</a>
                ) : (
                  <span><LogIn />{t("connect")}</span>
                )}
              </Button>
            ) : (
              <TokenDialog companyId={companyId} p={p} replace={!!s} />
            )}
            {s && (
              <ConfirmButton size="icon" variant="ghost" aria-label={t("remove")} message={t("removeConfirm")} onConfirm={() => run(() => removeCompanyTokenAction(p.key, companyId), { success: t("removed") })}>
                <Trash2 className="text-destructive" />
              </ConfirmButton>
            )}
          </div>
        )}
      </div>
      {test && (
        <div className="mt-3 rounded-lg bg-muted/50 p-3 text-sm">
          <p>{t("testResult", { name: test.name, n: test.accounts.length })}</p>
          <ul className="mt-2 space-y-1">
            {test.accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span className="num" dir="ltr">{a.id}</span>
                <span>{a.name}</span>
                {(a.currency || a.timezone) && <span className="num text-xs text-muted-foreground" dir="ltr">{[a.currency, a.timezone].filter(Boolean).join(" · ")}</span>}
                {linked.has(norm(a.id)) ? <Badge variant="success">{t("linked")}</Badge> : <Badge variant="muted">{t("notLinked")}</Badge>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">{t("linkHelp")}</p>
        </div>
      )}
    </li>
  );
}

/** Every platform's login for this company, plus the result of a sign-in that just came back. */
export function PlatformConnections({
  companyId,
  platforms,
  canEdit,
  linkedAccountIds,
  flash,
}: {
  companyId: string;
  platforms: PlatformConnection[];
  canEdit: boolean;
  linkedAccountIds: string[];
  flash: { provider: string; connected: string; error: string } | null;
}) {
  const t = useTranslations("tokens");
  const errorText = useErrorText();
  const router = useRouter();
  const pathname = usePathname();
  const shown = useRef(false);
  useEffect(() => {
    if (!flash || shown.current) return;
    shown.current = true;
    const label = platforms.find((p) => p.key === flash.provider)?.label ?? flash.provider;
    if (flash.error) toast.error(`${label}: ${flash.error === "denied" ? t("oauthDenied") : errorText(flash.error)}`);
    else if (flash.connected) toast.success(t("oauthConnected", { name: label, n: Number(flash.connected) || 0 }));
    router.replace(`${pathname}?tab=accounts`, { scroll: false });
  }, [flash, platforms, t, errorText, router, pathname]);
  const linked = new Set(linkedAccountIds.map((id) => id.replace(/^act_/i, "").toLowerCase()));
  return (
    <Card className="p-5">
      <p className="font-semibold">{t("sectionTitle")}</p>
      <p className="mb-4 text-sm text-muted-foreground">{canEdit ? t("sectionBody") : t("adminOnly")}</p>
      <ul className="divide-y">
        {platforms.map((p) => <Row key={p.key} companyId={companyId} p={p} canEdit={canEdit} linked={linked} />)}
      </ul>
    </Card>
  );
}
