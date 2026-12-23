import type { Wash } from "@/lib/terminal-api";
import { formatRsd, PAYMENT } from "@/app/terminal/[slug]/money";
import { focusRing, secondaryButton } from "../workers/styles";
import { Section } from "./Section";
import { formatWhen } from "./when";

const STATUS = [
  { label: "U toku", className: "text-[var(--wb-warning)]" },
  { label: "Završeno", className: "text-[var(--wb-success)]" },
  { label: "Stornirano", className: "text-[var(--wb-danger)]" },
];

// Set apart from "Ispravi": it cannot be undone.
const voidButton = `${focusRing} ml-auto inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--wb-danger)] bg-[var(--wb-surface)] px-4 text-sm font-medium text-[var(--wb-danger)]`;

export type WashAction = "void" | "correct";

interface Props {
  washes: Wash[];
  date: string;
  onAction: (action: WashAction, wash: Wash) => void;
}

export function WashList({ washes, date, onAction }: Props) {
  return (
    <Section title="Pranja tog dana">
      {washes.length === 0 ? (
        <p className="text-sm text-[var(--wb-muted)]">Nema pranja za izabrani dan.</p>
      ) : (
        <ul className="divide-y divide-[var(--wb-border)]">
          {washes.map((wash) => {
            const status = STATUS[wash.status] ?? STATUS[0];
            const voided = wash.status === 2;
            return (
              <li key={wash.id} className="space-y-1 py-3 text-sm break-words first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 font-mono text-base font-semibold">{wash.plateNumber}</span>
                  <span className={`shrink-0 font-mono text-xs uppercase tracking-wider ${status.className}`}>
                    {status.label}
                  </span>
                </div>
                <p className="font-medium">
                  {wash.service.name} · {wash.bay.name}
                </p>
                {wash.extras?.map((extra) => (
                  <p key={extra.id}>
                    + {extra.service.name} {formatRsd(extra.priceRsd)} (dodato: {extra.addedBy.name})
                  </p>
                ))}
                <p className={`font-mono tabular-nums ${voided ? "line-through text-[var(--wb-muted)]" : ""}`}>
                  {wash.priceRsd === null
                    ? `Po cenovniku ${formatRsd(wash.listPriceRsd)}`
                    : `${formatRsd(wash.priceRsd)}${wash.paymentMethod === null ? "" : ` · ${PAYMENT[wash.paymentMethod]}`}`}
                </p>
                {wash.priceRsd !== null && wash.priceRsd !== wash.listPriceRsd && (
                  <p className="text-[var(--wb-muted)]">
                    Cenovnik {formatRsd(wash.listPriceRsd)}
                    {wash.priceReason && ` · Razlog: ${wash.priceReason}`}
                  </p>
                )}
                <p className="text-[var(--wb-muted)]">
                  Početak: {formatWhen(wash.startedAt, date)}, {wash.startedBy.name}
                </p>
                {wash.completedAt && (
                  <p className="text-[var(--wb-muted)]">
                    Naplata: {formatWhen(wash.completedAt, date)}
                    {wash.completedBy && `, ${wash.completedBy.name}`}
                  </p>
                )}
                {wash.lastCorrection && (
                  <p className="text-[var(--wb-muted)]">
                    Poslednja ispravka: {formatWhen(wash.lastCorrection.at, date)},{" "}
                    {wash.lastCorrection.by?.name ?? "vlasnik"}
                  </p>
                )}
                {voided && (
                  <p className="text-[var(--wb-danger)]">
                    Storniranje{wash.voidedAt ? `: ${formatWhen(wash.voidedAt, date)}` : ""}. Razlog: {wash.voidReason}
                  </p>
                )}
                {!voided && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {wash.status === 1 && (
                      <button type="button" className={secondaryButton} onClick={() => onAction("correct", wash)}>
                        Ispravi
                      </button>
                    )}
                    <button type="button" className={voidButton} onClick={() => onAction("void", wash)}>
                      Storniraj
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
