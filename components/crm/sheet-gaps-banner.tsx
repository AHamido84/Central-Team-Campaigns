"use client";
import { DatabaseZap } from "lucide-react";
import { useTranslations } from "next-intl";
import { upgradeSheetAction } from "@/lib/actions/sync";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAction } from "@/components/forms/use-action";

export function SheetGapsBanner({ gaps }: { gaps: string[] }) {
  const t = useTranslations("crm.boards");
  const { pending, run } = useAction();
  if (!gaps.length) return null;
  return (
    <Card className="flex flex-col gap-3 border-warning/40 p-5 sm:flex-row sm:items-center">
      <DatabaseZap className="size-6 shrink-0 text-warning" />
      <div className="flex-1">
        <p className="font-semibold">{t("gapsTitle")}</p>
        <p className="num mt-1 text-xs text-muted-foreground" dir="ltr">{gaps.join(" · ")}</p>
      </div>
      <Button disabled={pending} onClick={() => run(() => upgradeSheetAction(), { success: t("gapsFixed") })}>{t("gapsFix")}</Button>
    </Card>
  );
}
