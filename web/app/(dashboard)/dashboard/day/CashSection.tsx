"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { saveCashCount, type CashCount, type DailyReport } from "@/lib/dashboard-api";
import { belgradeDateString, formatDateSr, formatTimeSr } from "@/lib/date-format";
import { formatRsd } from "@/app/terminal/[slug]/money";
import { focusRing, primaryButton } from "../workers/styles";
import { amountText, difference, parseAmount } from "./amounts";
import { Section } from "./Section";
import { verdict } from "./verdict";

const inputClass = `min-h-11 w-full rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 text-base text-[var(--wb-fg)] ${focusRing}`;
const AMOUNT_ERROR = "Unesite ispravan iznos (od 0 do 10.000.000).";

interface Props {
  report: DailyReport;
  onSaved: (cash: CashCount) => void;
  // The date while there is typed, unsaved input, otherwise null.
  onDirty: (date: string | null) => void;
}

type Fields = { opening: string; counted: string; pos: string; note: string };

// Keyed by date in the parent: the typed values belong to one day. A field that
// was typed into stays when the report is loaded again; the others follow it.
export function CashSection({ report, onSaved, onDirty }: Props) {
  const saved = report.cash;
  const stored: Fields = {
    opening: amountText(saved?.openingCashRsd ?? report.suggestedOpeningCashRsd),
    counted: saved ? amountText(saved.countedCashRsd) : "",
    pos: saved?.posCardRsd != null ? amountText(saved.posCardRsd) : "",
    note: saved?.note ?? "",
  };
  const [typed, setTyped] = useState<Partial<Fields>>({});
  const { opening, counted, pos, note } = { ...stored, ...typed };
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const inFlight = useRef(false);

  const { cashRsd, cardRsd } = report.totals;
  const openingAmount = parseAmount(opening);
  const countedAmount = parseAmount(counted);
  const posAmount = pos.trim() ? parseAmount(pos) : null;
  const expected = openingAmount === null ? null : difference(openingAmount, -cashRsd);
  const cashResult =
    openingAmount === null || countedAmount === null ? null : verdict(difference(countedAmount, openingAmount, cashRsd));
  const cardResult = posAmount === null ? null : verdict(difference(posAmount, cardRsd));
  const dirty = (Object.keys(typed) as (keyof Fields)[]).some((field) => typed[field] !== stored[field]);

  useEffect(() => {
    onDirty(dirty ? report.date : null);
    return () => onDirty(null);
  }, [dirty, report.date, onDirty]);

  function edit(field: keyof Fields) {
    return (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const { value } = e.target;
      setTyped((prev) => ({ ...prev, [field]: value }));
      setError(null);
      setDone(false);
    };
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    setDone(false);
    if (!opening.trim()) return setError("Unesite početno stanje kase.");
    if (!counted.trim()) return setError("Unesite koliko je izbrojano u kasi.");
    if (openingAmount === null || countedAmount === null || (pos.trim() && posAmount === null)) {
      return setError(AMOUNT_ERROR);
    }

    setError(null);
    inFlight.current = true;
    setSaving(true);
    const sent = typed;
    try {
      const cash = await saveCashCount(report.date, {
        openingCashRsd: openingAmount,
        countedCashRsd: countedAmount,
        posCardRsd: posAmount,
        note: note.trim() || null,
      });
      // Unless something was typed while the save was on its way.
      setTyped((current) => (current === sent ? {} : current));
      setDone(true);
      onSaved(cash);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? err.message : "Čuvanje nije uspelo. Pokušajte ponovo.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const amountField = (id: string, label: string, value: string, field: keyof Fields) => (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input id={id} inputMode="decimal" autoComplete="off" value={value} onChange={edit(field)} className={`${inputClass} font-mono`} />
    </div>
  );

  const result = (label: string, value: ReturnType<typeof verdict> | null, empty: string) => (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
      <span className="text-sm text-[var(--wb-muted)]">{label}</span>
      {value ? (
        <span className={`text-lg font-semibold ${value.className}`}>{value.text}</span>
      ) : (
        <span className="text-sm text-[var(--wb-muted)]">{empty}</span>
      )}
    </div>
  );

  const savedDay = saved && belgradeDateString(new Date(saved.savedAt));

  return (
    <Section title="Kasa">
      <form onSubmit={handleSubmit} noValidate className="space-y-3">
        {amountField("cash-opening", "Početno stanje kase", opening, "opening")}
        {amountField("cash-counted", "Izbrojano u kasi", counted, "counted")}
        {amountField("cash-pos", "Zbir sa POS terminala (nije obavezno)", pos, "pos")}

        <div role="group" aria-label="Rezultat" className="space-y-1 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-bg)] p-3">
          <p className="text-sm">
            {expected === null
              ? "Unesite ispravno početno stanje kase."
              : `U kasi treba da bude ${formatRsd(expected)} (početno ${formatRsd(openingAmount!)} + keš ${formatRsd(cashRsd)}).`}
          </p>
          {result("Keš", cashResult, "upišite izbrojani iznos")}
          <p className="text-sm">Karticama naplaćeno {formatRsd(cardRsd)}.</p>
          {result("Kartice", cardResult, "bez zbira sa POS terminala")}
        </div>

        <div className="space-y-1">
          <label htmlFor="cash-note" className="text-sm font-medium">
            Napomena
          </label>
          <textarea id="cash-note" rows={2} maxLength={500} value={note} onChange={edit("note")} className={`${inputClass} py-2`} />
        </div>

        {error && (
          <p role="alert" className="text-sm text-[var(--wb-danger)]">
            {error}
          </p>
        )}
        <p role="status" className="text-sm text-[var(--wb-success)] empty:hidden">
          {done && !dirty ? "Sačuvano." : null}
        </p>
        {saved && savedDay && (
          <p className="text-sm text-[var(--wb-muted)]">
            Poslednji put sačuvano: {formatDateSr(new Date(saved.savedAt), { timeZone: "Europe/Belgrade" })} u{" "}
            {formatTimeSr(saved.savedAt)}
          </p>
        )}

        {dirty && <p className="text-sm font-medium text-[var(--wb-warning)]">Izmene nisu sačuvane.</p>}
        <button type="submit" className={`${primaryButton} w-full`} disabled={saving}>
          {saving ? "Čuvanje…" : "Sačuvaj"}
        </button>
      </form>
    </Section>
  );
}
