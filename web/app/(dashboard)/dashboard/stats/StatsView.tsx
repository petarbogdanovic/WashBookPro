"use client";

import { useEffect, useState } from "react";
import { LoadError } from "@/components/dashboard/LoadError";
import { getDashboardStats, type StatsResponse } from "@/lib/dashboard-api";
import { belgradeDateString } from "@/lib/date-format";

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-5">
      <p className="text-sm font-medium text-[var(--wb-muted)]">{label}</p>
      <p className="mt-1 text-3xl font-bold text-[var(--wb-fg)]">{value}</p>
      {sub && <p className="mt-1 text-xs text-[var(--wb-muted)]">{sub}</p>}
    </div>
  );
}

export function StatsView() {
  const [date, setDate] = useState<Date>(new Date());
  const [attempt, setAttempt] = useState(0);
  // Keyed by the question asked, so neither a failure nor a late answer for
  // another day ever shows as this day.
  const [answer, setAnswer] = useState<{ key: string; stats: StatsResponse | null }>();
  const day = belgradeDateString(date);
  const key = `${day}|${attempt}`;

  useEffect(() => {
    let ignore = false;
    getDashboardStats(day).then(
      (stats) => !ignore && setAnswer({ key, stats }),
      () => !ignore && setAnswer({ key, stats: null }),
    );
    return () => {
      ignore = true;
    };
  }, [day, key]);

  const current = answer?.key === key ? answer : null;
  const stats = current?.stats;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-[var(--wb-fg)]">Statistike</h1>
        <input
          type="date"
          value={belgradeDateString(date)}
          onChange={(e) => setDate(new Date(e.target.value))}
          className="rounded-md border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 py-1.5 text-sm text-[var(--wb-fg)] outline-none focus:border-[var(--wb-accent)]"
        />
      </div>

      {!current ? (
        <div className="text-sm text-[var(--wb-muted)]">Učitavanje...</div>
      ) : !stats ? (
        <LoadError message="Greška pri učitavanju statistika. Pokušajte ponovo." onRetry={() => setAttempt((n) => n + 1)} />
      ) : (
        <>
          {/* Danas */}
          <div>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-[var(--wb-muted)]">
              Danas —{" "}
              {date.toLocaleDateString("sr-Latn-RS", {
                day: "numeric",
                month: "long",
                year: "numeric",
                timeZone: "Europe/Belgrade",
              })}
            </h2>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <KpiCard
                label="Ukupno rezervacija"
                value={String(stats.today.total)}
              />
              <KpiCard
                label="Završene"
                value={String(stats.today.completed)}
                sub={`Otkazano: ${stats.today.cancelled}`}
              />
              <KpiCard
                label="Na čekanju"
                value={String(stats.today.pending)}
              />
              <KpiCard
                label="Prihod danas"
                value={`${stats.today.revenueRsd.toLocaleString("sr-Latn-RS")} RSD`}
                sub="samo završene"
              />
            </div>
          </div>

          {/* Mesec */}
          <div>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-[var(--wb-muted)]">
              Ovaj mesec
            </h2>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
              <KpiCard
                label="Ukupno rezervacija"
                value={String(stats.month.total)}
              />
              <KpiCard
                label="Završene"
                value={String(stats.month.completed)}
              />
              <KpiCard
                label="Prihod mesec"
                value={`${stats.month.revenueRsd.toLocaleString("sr-Latn-RS")} RSD`}
                sub="samo završene"
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}