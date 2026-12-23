"use client";

import type { Wash } from "@/lib/terminal-api";
import { belgradeDateString, belgradeNoon, formatDateSr, formatTimeSr } from "@/lib/date-format";
import ExtraLines from "./ExtraLines";
import { formatRsd, PAYMENT } from "./money";

interface Props {
  wash: Wash;
  // The day being viewed: a wash started earlier also shows its date.
  date: string;
  customerName?: string;
  // Given only when the action is allowed.
  onFinish?: () => void;
  onAdd?: () => void;
  onCorrect?: () => void;
}

export default function WashCard({ wash: w, date, customerName, onFinish, onAdd, onCorrect }: Props) {
  const voided = w.status === 2;
  const extras = w.extras ?? [];
  // A time, with its date when that is not the day being viewed.
  const when = (iso: string) => {
    const day = belgradeDateString(new Date(iso));
    const time = formatTimeSr(iso);
    return day === date ? time : `${time}, ${formatDateSr(belgradeNoon(day), { timeZone: "Europe/Belgrade" })}`;
  };

  return (
    <article
      className={`rounded-2xl border border-[var(--wb-border)] p-4 text-base ${
        voided ? "bg-[var(--wb-surface-muted)] text-[var(--wb-muted)]" : "bg-[var(--wb-surface)]"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className={`font-mono font-semibold break-all ${voided ? "text-lg" : "text-3xl"}`}>{w.plateNumber}</p>
        {voided && (
          <span className="rounded-full border border-[var(--wb-border-strong)] px-3 py-0.5">Stornirano</span>
        )}
      </div>

      {customerName && <p className="mt-1 text-xl font-semibold break-words">{customerName}</p>}
      <p className="text-lg">{w.service.name}</p>
      <ExtraLines extras={extras} />
      {w.status === 0 && extras.length > 0 && (
        <p className="text-lg font-semibold">Ukupno: {formatRsd(w.listPriceRsd)}</p>
      )}
      <p className="text-[var(--wb-muted)]">
        {w.bay.name}
        {w.status !== 1 && ` · Početak ${when(w.startedAt)}`}
      </p>
      {w.status !== 1 && <p className="text-[var(--wb-muted)]">Radnik: {w.startedBy.name}</p>}
      {w.status === 1 && w.priceRsd !== null && w.paymentMethod !== null && (
        <div className="mt-1">
          <p className="text-lg font-semibold text-[var(--wb-success)]">
            {formatRsd(w.priceRsd)} · {PAYMENT[w.paymentMethod]}
          </p>
          <p className="text-[var(--wb-muted)]">
            Početak: {w.startedBy.name}, {when(w.startedAt)}
          </p>
          <p className="text-[var(--wb-muted)]">Naplata: {w.completedBy?.name}</p>
          {w.lastCorrection && (
            <p className="font-semibold">
              Ispravka: {w.lastCorrection.by?.name ?? "vlasnik"}, {when(w.lastCorrection.at)}
            </p>
          )}
        </div>
      )}
      {voided && w.voidReason && <p className="italic break-words">{w.voidReason}</p>}
      {onFinish && (
        <button
          type="button"
          onClick={onFinish}
          className="mt-4 min-h-16 w-full rounded-xl bg-[var(--wb-accent)] px-3 text-lg font-semibold text-[var(--wb-on-accent)]"
        >
          Gotovo i naplaćeno
        </button>
      )}
      {onAdd && (
        <button
          type="button"
          onClick={onAdd}
          className="mt-3 min-h-16 w-full rounded-xl border-2 border-[var(--wb-border-strong)] px-3 text-lg font-semibold"
        >
          + Dodaj uslugu
        </button>
      )}
      {onCorrect && (
        <button
          type="button"
          onClick={onCorrect}
          className="mt-4 min-h-14 w-full rounded-xl border-2 border-[var(--wb-border-strong)] px-3 text-lg font-semibold"
        >
          Ispravi
        </button>
      )}
    </article>
  );
}
