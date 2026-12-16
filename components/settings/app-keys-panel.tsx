"use client";
import { useState } from "react";
import { CheckCircle2, Copy, ExternalLink, ShieldCheck, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { saveAppCredentialsAction } from "@/lib/actions/sync";
import type { CredentialField } from "@/lib/sync/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAction } from "@/components/forms/use-action";

interface Platform {
  key: string;
  label: string;
  auth: "token" | "oauth";
  setupUrl: string;
  fields: CredentialField[];
  saved: Record<string, string>;
  redirectUri: string;
}

function PlatformKeys({ p }: { p: Platform }) {
  const t = useTranslations("adApps");
  const { pending, run } = useAction();
  const [values, setValues] = useState<Record<string, string>>({});
  const ready = p.fields.every((f) => f.optional || p.saved[f.key]);
  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <p className="me-auto text-lg font-semibold">{p.label}</p>
        {ready ? <Badge variant="success"><CheckCircle2 className="size-3" />{t("ready")}</Badge> : <Badge variant="muted"><XCircle className="size-3" />{t("notReady")}</Badge>}
        {p.setupUrl && (
          <a href={p.setupUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
            {t("openConsole")}
            <ExternalLink className="size-3.5" />
          </a>
        )}
      </div>
      <ol className="mb-4 list-decimal space-y-1 ps-5 text-sm text-muted-foreground">
        {(t.raw(`steps.${p.key}`) as string[]).map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      {p.redirectUri && (
        <div className="mb-4 rounded-lg bg-muted/50 p-3 text-sm">
          <p className="mb-1 text-xs text-muted-foreground">{t("redirectUri")}</p>
          <div className="flex items-center gap-2">
            <code className="num min-w-0 flex-1 truncate" dir="ltr">{p.redirectUri}</code>
            <Button size="icon" variant="ghost" aria-label={t("copy")} onClick={() => navigator.clipboard.writeText(p.redirectUri).then(() => toast.success(t("copied")))}>
              <Copy />
            </Button>
          </div>
        </div>
      )}
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => saveAppCredentialsAction(p.key, values), { success: t("saved"), onSuccess: () => setValues({}) });
        }}
      >
        {p.fields.map((f) => (
          <Field key={f.key} label={t(`fields.${f.key}`)} htmlFor={`${p.key}-${f.key}`} hint={p.saved[f.key] ? t("savedAs", { v: p.saved[f.key] }) : f.optional ? t("optional") : undefined}>
            <Input
              id={`${p.key}-${f.key}`}
              type={f.secret ? "password" : "text"}
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              className="num"
              placeholder={p.saved[f.key] ? t("keep") : ""}
              value={values[f.key] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            />
          </Field>
        ))}
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button type="submit" disabled={pending || !Object.values(values).some((v) => v.trim())}>{t("save")}</Button>
          <span className="flex items-center gap-1 text-xs text-muted-foreground"><ShieldCheck className="size-3" />{t("encrypted")}</span>
        </div>
      </form>
    </Card>
  );
}

export function AppKeysPanel({ platforms, appUrlSet }: { platforms: Platform[]; appUrlSet: boolean }) {
  const t = useTranslations("adApps");
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {!appUrlSet && <p className="text-sm text-warning">{t("appUrlWarning")}</p>}
      {platforms.map((p) => <PlatformKeys key={p.key} p={p} />)}
    </div>
  );
}
