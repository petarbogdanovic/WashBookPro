"use client";

import type { Wash } from "@/lib/terminal-api";
import { belgradeDateString, belgradeNoon, formatDateSr, formatTimeSr } from "@/lib/date-format";
import { formatRsd, PAYMENT } from "./money";

interface Props {
  wash: Wash;
  // The day being viewed: a wash started earlier also shows its date.
  date: string;
  customerName?: string;
  // Given only when the action is allowed.
  onFinish?: () => void;
  onCorrect?: () => void;
}

export default function WashCard({ wash: w, date, customerName, onFinish, onCorrect }: Props) {
  const voided = w.status === 2;
  const startedOn = belgradeDateString(new Date(w.startedAt));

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
      <p className="text-[var(--wb-muted)]">
        {w.bay.name} · Početak {formatTimeSr(w.startedAt)}
        {startedOn !== date && `, ${formatDateSr(belgradeNoon(startedOn), { timeZone: "Europe/Belgrade" })}`}
      </p>
      {w.status !== 1 && <p className="text-[var(--wb-muted)]">Radnik: {w.startedBy.name}</p>}
      {w.status === 1 && w.priceRsd !== null && w.paymentMethod !== null && (
        <div className="mt-1">
          <p className="text-lg font-semibold text-[var(--wb-success)]">
            {formatRsd(w.priceRsd)} · {PAYMENT[w.paymentMethod]}
          </p>
          <p className="text-[var(--wb-muted)]">Počeo: {w.startedBy.name}</p>
          <p className="text-[var(--wb-muted)]">Naplatio: {w.completedBy?.name}</p>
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
