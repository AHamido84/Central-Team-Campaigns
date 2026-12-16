"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { companyDataAction, deleteCompanyAction } from "@/lib/actions/companies";
import { BLOCKING } from "@/lib/companies/blocking";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useAction } from "@/components/forms/use-action";

/** Admin only, archived companies only. Shows what will go, then asks for the company name. */
export function DeleteCompanyButton({ id, name }: { id: string; name: string }) {
  const t = useTranslations("companies.delete");
  const router = useRouter();
  const { pending, run } = useAction();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [typed, setTyped] = useState("");
  const entries = Object.entries(counts ?? {});
  const blocked = entries.some(([k, n]) => n > 0 && (BLOCKING as readonly string[]).includes(k));
  return (
    <>
      <Button
        variant="outline"
        className="text-destructive"
        disabled={pending}
        onClick={() => {
          setTyped("");
          setCounts(null);
          setOpen(true);
          run(() => companyDataAction(id), { success: false, onSuccess: setCounts });
        }}
      >
        <Trash2 />
        {t("button")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("title", { name })}</DialogTitle>
            <DialogDescription>{t("body")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 text-sm">
            {!counts ? (
              <p className="text-muted-foreground">{t("counting")}</p>
            ) : entries.length ? (
              <ul className="space-y-1 rounded-lg bg-muted/50 p-3">
                {entries.map(([k, n]) => (
                  <li key={k} className="flex justify-between gap-4">
                    <span>{t.has(`tables.${k}`) ? t(`tables.${k}`) : k}</span>
                    <span className="num font-medium">{n}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">{t("empty")}</p>
            )}
            {blocked ? (
              <p className="text-destructive">{t("blocked")}</p>
            ) : (
              <Field label={t("typeName", { name })} htmlFor="del-name">
                <Input id="del-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
              </Field>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{t("cancel")}</Button>
            <Button
              variant="destructive"
              disabled={pending || !counts || blocked || typed.trim() !== name.trim()}
              onClick={() =>
                run(() => deleteCompanyAction(id, typed), {
                  success: false,
                  onSuccess: () => {
                    toast.success(t("done", { name }));
                    setOpen(false);
                    router.push("/companies?archived=1");
                  },
                })
              }
            >
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
