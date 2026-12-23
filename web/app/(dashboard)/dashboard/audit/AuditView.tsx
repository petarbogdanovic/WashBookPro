"use client";

import { useEffect, useRef, useState } from "react";
import { DayNav, useToday } from "@/components/dashboard/DayNav";
import { LoadError } from "@/components/dashboard/LoadError";
import { getAudit, type AuditItem } from "@/lib/dashboard-api";
import { formatTimeSr } from "@/lib/date-format";
import { focusRing, secondaryButton } from "../workers/styles";
import { actorName, describe, subjectText } from "./describe";

type Loaded = { key: string; items: AuditItem[]; next: string | null; moreFailed: boolean };

export function AuditView() {
  const today = useToday();
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked ?? today;
  const [important, setImportant] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const moreInFlight = useRef<string | null>(null);
  // One key per question, so a late answer to an earlier one is never shown.
  const key = `${date}|${important}|${attempt}`;

  useEffect(() => {
    if (!date) return;
    let ignore = false;
    getAudit(date, important).then(
      (page) => !ignore && setLoaded({ key, items: page.items, next: page.next, moreFailed: false }),
      () => !ignore && setFailedKey(key),
    );
    return () => {
      ignore = true;
    };
  }, [date, important, key]);

  async function loadMore() {
    if (!date || !loaded?.next || moreInFlight.current === key) return;
    moreInFlight.current = key;
    setLoadingMore(true);
    setLoaded((prev) => prev && { ...prev, moreFailed: false });
    try {
      const page = await getAudit(date, important, loaded.next);
      setLoaded((prev) =>
        prev?.key === key ? { ...prev, items: [...prev.items, ...page.items], next: page.next } : prev,
      );
    } catch {
      setLoaded((prev) => (prev?.key === key ? { ...prev, moreFailed: true } : prev));
    } finally {
      moreInFlight.current = null;
      setLoadingMore(false);
    }
  }

  const shown = loaded?.key === key ? loaded : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4 text-[var(--wb-fg)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Istorija promena</h1>
        {date && today && (
          <DayNav date={date} today={today} onPick={(next) => setPicked(next === today ? null : next)} />
        )}
      </div>

      <label className="flex min-h-11 w-fit items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          checked={important}
          onChange={(e) => setImportant(e.target.checked)}
          className={`size-5 accent-[var(--wb-accent)] ${focusRing}`}
        />
        Samo važno
      </label>

      {!shown ? (
        failedKey === key ? (
          <LoadError
            message="Greška pri učitavanju istorije promena. Pokušajte ponovo."
            onRetry={() => setAttempt((n) => n + 1)}
          />
        ) : (
          <p className="text-sm text-[var(--wb-muted)]">Učitavanje istorije…</p>
        )
      ) : shown.items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[var(--wb-border-strong)] p-6 text-center text-sm text-[var(--wb-muted)]">
          {important ? "Nema važnih promena za izabrani dan." : "Nema promena za izabrani dan."}
        </p>
      ) : (
        <>
          <ul
            aria-label="Promene"
            className="divide-y divide-[var(--wb-border)] rounded-xl border border-[var(--wb-border)] bg-[var(--wb-surface)]"
          >
            {shown.items.map((item) => (
              <li key={item.id} className="space-y-1 p-4 text-sm break-words">
                <div className="flex items-start justify-between gap-3 text-[var(--wb-muted)]">
                  <span className="min-w-0 font-medium">{subjectText(item.subject)}</span>
                  <span className="shrink-0 font-mono text-xs">{formatTimeSr(item.at)}</span>
                </div>
                <p>
                  <strong className="font-semibold">{actorName(item.actor)}:</strong> {describe(item)}.
                </p>
                {item.reason && <p>Razlog: {item.reason}</p>}
              </li>
            ))}
          </ul>
          {shown.moreFailed && (
            <p role="alert" className="text-sm text-[var(--wb-danger)]">
              Starije promene nisu učitane. Pokušajte ponovo.
            </p>
          )}
          {shown.next && (
            <button type="button" className={`${secondaryButton} w-full`} disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? "Učitavanje…" : "Učitaj još"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
