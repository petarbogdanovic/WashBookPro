import type { DailyReport } from "@/lib/dashboard-api";
import { formatRsd } from "@/app/terminal/[slug]/money";
import { difference } from "./amounts";
import { verdict } from "./verdict";

function Result({ label, diff, detail }: { label: string; diff: number; detail: string }) {
  const { text, className, frame } = verdict(diff);
  return (
    <div className={`rounded-xl border-2 p-4 ${frame}`}>
      <p className={`text-2xl font-semibold break-words ${className}`}>
        {label}: {text}
      </p>
      <p className="text-sm">{detail}</p>
    </div>
  );
}

// Whether the money is there, and how much there should be.
export function Outcome({ report }: { report: DailyReport }) {
  const { cash, totals, suggestedOpeningCashRsd: suggested } = report;

  if (!cash) {
    return (
      <section aria-label="Stanje kase" className="rounded-xl border-2 border-[var(--wb-warning)] bg-[var(--wb-warning)]/10 p-4">
        <p className="text-2xl font-semibold text-[var(--wb-warning)]">Kasa još nije prebrojana</p>
        <p className="font-medium">U kasi treba: {formatRsd(difference(suggested, -totals.cashRsd))}</p>
        <p className="text-sm">
          {suggested > 0
            ? `Uračunato je predloženo početno stanje ${formatRsd(suggested)}, iz prethodnog brojanja.`
            : "Početno stanje kase nije uneto, računa se 0 RSD."}
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Stanje kase" className="space-y-2">
      <Result
        label="Kasa"
        diff={cash.cashDifferenceRsd}
        detail={`U kasi treba: ${formatRsd(cash.expectedCashRsd)} · izbrojano: ${formatRsd(cash.countedCashRsd)}`}
      />
      {cash.posCardRsd !== null && cash.cardDifferenceRsd !== null && (
        <Result
          label="Kartice"
          diff={cash.cardDifferenceRsd}
          detail={`Karticama treba: ${formatRsd(difference(cash.posCardRsd, cash.cardDifferenceRsd))} · na POS terminalu: ${formatRsd(cash.posCardRsd)}`}
        />
      )}
    </section>
  );
}
