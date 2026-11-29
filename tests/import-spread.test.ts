import { describe, expect, it } from "vitest";
import { metaAdapter } from "@/lib/import/adapters/meta";
import { detectMapping, isValid, splitTotal, transformRows } from "@/lib/import/transform";

describe("period rows are shared out over their days", () => {
  it("splits totals exactly", () => {
    const money = splitTotal(1769.92, 72, 2);
    expect(money.length).toBe(72);
    expect(Math.round(money.reduce((a, b) => a + b, 0) * 100)).toBe(176992);
    const counts = splitTotal(4, 72, 0);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(4);
    expect(counts.every((c) => Number.isInteger(c))).toBe(true);
  });

  it("turns a Meta period export into valid daily rows", () => {
    const headers = ["Reporting starts", "Reporting ends", "Campaign name", "Results", "Result indicator", "Amount spent (SAR)", "Impressions", "Reach"];
    const rows = [
      ["2026-09-19", "2026-11-29", "National Day", "4", "actions:offsite_conversion.fb_pixel_purchase", "1769.92", "78900", "37464"],
      ["2026-09-19", "2026-11-29", "October", "", "", "1085.71", "49803", "22363"],
      ["2026-10-01", "2026-10-01", "Daily row", "2", "", "10", "1000", "500"],
    ];
    const mapping = detectMapping(headers, metaAdapter);
    const { rows: out } = transformRows(headers, rows, mapping, metaAdapter);
    expect(out.length).toBe(72 + 72 + 1);
    expect(out.every(isValid)).toBe(true);
    const nd = out.filter((r) => r.campaign_name === "National Day");
    expect(nd[0].date).toBe("2026-09-19");
    expect(nd.at(-1)!.date).toBe("2026-11-29");
    expect(nd.reduce((a, r) => a + r.impressions, 0)).toBe(78900);
    expect(nd.reduce((a, r) => a + r.purchases, 0)).toBe(4);
    expect(out.find((r) => r.campaign_name === "Daily row")!.spreadDays).toBeUndefined();
  });

  it("rejects ranges longer than 400 days", () => {
    const headers = ["Reporting starts", "Reporting ends", "Campaign name", "Amount spent (SAR)"];
    const { rows } = transformRows(headers, [["2023-10-29", "2026-11-28", "Old", "100"]], detectMapping(headers, metaAdapter), metaAdapter);
    expect(rows[0].issues).toContain("rangeTooLong");
    expect(isValid(rows[0])).toBe(false);
  });
});
