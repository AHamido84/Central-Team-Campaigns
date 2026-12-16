"use client";
import { useLocale, useTranslations } from "next-intl";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatCompact, formatNumber } from "@/lib/format";

const AXIS = { stroke: "var(--chart-axis)", fontSize: 11, tickLine: false, axisLine: false } as const;

/** New customers per day as bars, sales per day as a line (same unit, one axis). */
export function CrmDailyChart({ data }: { data: { date: string; customers: number; sold: number }[] }) {
  const t = useTranslations("crm");
  const locale = useLocale();
  return (
    <div dir="ltr" className="h-56">
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="date" {...AXIS} tickFormatter={(d: string) => d.slice(5).replace("-", "/")} minTickGap={24} />
          <YAxis {...AXIS} width={40} allowDecimals={false} tickFormatter={(v) => formatCompact(v, locale)} />
          <Tooltip
            content={({ active, payload, label }) =>
              active && payload?.length ? (
                <div className="rounded-lg border bg-card px-3 py-2 text-xs shadow-soft" dir="auto">
                  <p className="num mb-1 font-medium text-muted-foreground" dir="ltr">{label}</p>
                  {payload.map((p) => (
                    <p key={String(p.dataKey)} className="flex items-center gap-2">
                      <span className="size-2.5 rounded-sm" style={{ background: String(p.color) }} />
                      <span className="text-muted-foreground">{t(`kpi.${String(p.dataKey)}`)}</span>
                      <span className="num ms-auto ps-3 font-semibold">{formatNumber(Number(p.value ?? 0), locale)}</span>
                    </p>
                  ))}
                </div>
              ) : null
            }
            cursor={{ fill: "var(--chart-grid)", opacity: 0.4 }}
          />
          <Bar dataKey="customers" fill="var(--series-1)" radius={[3, 3, 0, 0]} isAnimationActive={false} />
          <Line type="monotone" dataKey="sold" stroke="var(--series-3)" strokeWidth={2} dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
