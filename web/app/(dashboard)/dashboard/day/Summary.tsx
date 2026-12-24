import type { DailyReport } from "@/lib/dashboard-api";
import { formatRsd } from "@/app/terminal/[slug]/money";
import { card, eyebrow } from "./Section";

export function Summary({ report, onShowAttention }: { report: DailyReport; onShowAttention: () => void }) {
  const { totals, attention } = report;

  const figure = (label: string, value: string, large = false) => (
    <div className="min-w-0">
      <p className={eyebrow}>{label}</p>
      <p className={`font-mono font-semibold tabular-nums break-words ${large ? "text-2xl" : "text-base"}`}>{value}</p>
    </div>
  );

  return (
    <section aria-label="Ukupno" className={`${card} space-y-2 p-4`}>
      <div className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 sm:grid-cols-[auto_auto_auto_auto] sm:justify-start sm:gap-x-12">
        {figure("Broj pranja", String(totals.count), true)}
        {figure("Ukupno", formatRsd(totals.revenueRsd), true)}
        {figure("Keš", formatRsd(totals.cashRsd))}
        {figure("Kartica", formatRsd(totals.cardRsd))}
      </div>
      <p className="text-sm text-[var(--wb-muted)]">
        U toku: {totals.inProgressCount} · Stornirano: {totals.voidedCount}
      </p>
      {attention.length > 0 && (
        <a href="#paznja" onClick={onShowAttention} className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--wb-accent-text)] underline">
          Za proveru: {attention.length}
        </a>
      )}
    </section>
  );
}
