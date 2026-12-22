"use client";

import type { Wash } from "@/lib/terminal-api";
import { belgradeDateString, belgradeNoon, formatDateSr, formatTimeSr } from "@/lib/date-format";

interface Props {
  wash: Wash;
  // The day being viewed: a wash started earlier also shows its date.
  date: string;
  customerName?: string;
}

const PAYMENT = ["Keš", "Kartica"];

export default function WashCard({ wash: w, date, customerName }: Props) {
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
      <p className="text-[var(--wb-muted)]">Radnik: {w.startedBy.name}</p>
      {w.status === 1 && w.priceRsd !== null && w.paymentMethod !== null && (
        <p className="mt-1 text-lg font-semibold text-[var(--wb-success)]">
          {w.priceRsd.toLocaleString("sr-Latn-RS")} RSD · {PAYMENT[w.paymentMethod]}
        </p>
      )}
      {voided && w.voidReason && <p className="italic break-words">{w.voidReason}</p>}
    </article>
  );
}
