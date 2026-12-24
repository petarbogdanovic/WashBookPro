"use client";

import { useEffect, useRef, useState } from "react";
import { DayNav, useRefreshOnReturn, useToday } from "@/components/dashboard/DayNav";
import { LoadError } from "@/components/dashboard/LoadError";
import { getDailyReport, type CashCount, type DailyReport } from "@/lib/dashboard-api";
import { belgradeNoon, formatDateSr } from "@/lib/date-format";
import { getWashes, type Wash } from "@/lib/terminal-api";
import { secondaryButton } from "../workers/styles";
import { AttentionList } from "./AttentionList";
import { Breakdown } from "./Breakdown";
import { CashSection } from "./CashSection";
import { Outcome } from "./Outcome";
import { Summary } from "./Summary";
import { WashDialog } from "./WashDialog";
import { WashList, type WashAction } from "./WashList";

type Day = { date: string; report: DailyReport; washes: Wash[] };

export function DayView() {
  const today = useToday();
  const [picked, setPicked] = useState<string | null>(null);
  // The day whose cash form has unsaved input. A new day does not replace it.
  const [dirtyDate, setDirtyDate] = useState<string | null>(null);
  const date = picked ?? dirtyDate ?? today;
  // For an answer that arrives after the page has moved on.
  const shownDate = useRef(date);
  useEffect(() => {
    shownDate.current = date;
  }, [date]);
  // The last answer for a day; stays on screen while the same day loads again.
  const [day, setDay] = useState<Day | null>(null);
  const [failedDate, setFailedDate] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<{ action: WashAction; wash: Wash } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The day whose attention list is expanded (one column only). Kept by date, so
  // another day starts collapsed and a reload of the same day changes nothing.
  const [attentionDate, setAttentionDate] = useState<string | null>(null);

  useEffect(() => {
    if (!date) return;
    let ignore = false;
    Promise.all([getDailyReport(date), getWashes(date)]).then(
      ([report, washes]) => {
        if (ignore) return;
        setDay({ date, report, washes });
        setFailedDate(null);
      },
      () => !ignore && setFailedDate(date),
    );
    return () => {
      ignore = true;
    };
  }, [date, attempt]);

  const reload = () => setAttempt((n) => n + 1);
  useRefreshOnReturn(reload);

  function retry() {
    setFailedDate(null);
    reload();
  }

  function pick(next: string) {
    setNotice(null);
    // The same day again: the date does not change, so nothing else would load it.
    if (next === date) return retry();
    setFailedDate(null);
    setDirtyDate(null);
    setAttentionDate(null);
    setPicked(next === today ? null : next);
  }

  function cashSaved(savedDate: string, cash: CashCount) {
    setDay((prev) => (prev?.date === savedDate ? { ...prev, report: { ...prev.report, cash } } : prev));
    // Stays on the saved day, also when midnight has passed meanwhile; a day picked
    // while the save was on its way is left alone.
    if (savedDate === shownDate.current) setPicked(savedDate === today ? null : savedDate);
    reload();
  }

  const shown = day && day.date === date ? day : null;
  const failed = failedDate !== null && failedDate === date;
  const newDayWaiting = picked === null && dirtyDate !== null && dirtyDate !== today;

  return (
    <div className="mx-auto max-w-5xl space-y-4 text-[var(--wb-fg)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Pregled dana</h1>
        {date && today && <DayNav date={date} today={today} onPick={pick} />}
      </div>

      <p role="status" className="text-sm text-[var(--wb-success)] empty:hidden">
        {notice}
      </p>
      {newDayWaiting && (
        <p role="alert" className="rounded-xl border border-[var(--wb-warning)] p-4 text-sm text-[var(--wb-warning)]">
          Počeo je novi dan. Uneti iznosi za {formatDateSr(belgradeNoon(dirtyDate), { timeZone: "Europe/Belgrade" })} nisu
          sačuvani. Sačuvajte ih, ili pritisnite „Danas“ da ih odbacite.
        </p>
      )}

      {!shown ? (
        failed ? (
          <LoadError message="Greška pri učitavanju pregleda dana. Pokušajte ponovo." onRetry={retry} />
        ) : (
          <p className="text-sm text-[var(--wb-muted)]">Učitavanje pregleda…</p>
        )
      ) : (
        <>
          {failed && (
            <div className="space-y-2 rounded-xl border border-[var(--wb-danger)] p-4">
              <p role="alert" className="text-sm text-[var(--wb-danger)]">
                Pregled nije osvežen, pa prikazani zbirovi možda nisu tačni.
              </p>
              <button type="button" className={secondaryButton} onClick={retry}>
                Pokušaj ponovo
              </button>
            </div>
          )}
          <Summary report={shown.report} onShowAttention={() => setAttentionDate(shown.date)} />
          <Outcome report={shown.report} />
          <div className="grid gap-4 lg:grid-cols-2">
            <CashSection
              key={shown.date}
              report={shown.report}
              onDirty={setDirtyDate}
              onSaved={(cash) => cashSaved(shown.date, cash)}
            />
            <AttentionList
              items={shown.report.attention}
              date={shown.date}
              open={attentionDate === shown.date}
              onToggle={() => setAttentionDate(attentionDate === shown.date ? null : shown.date)}
            />
          </div>
          <Breakdown report={shown.report} />
          <WashList
            washes={shown.washes}
            date={shown.date}
            onAction={(action, wash) => {
              setNotice(null);
              setDialog({ action, wash });
            }}
          />
        </>
      )}

      {dialog && (
        <WashDialog
          {...dialog}
          onClose={() => setDialog(null)}
          onStale={reload}
          onSaved={(message) => {
            setDialog(null);
            setNotice(message);
            reload();
          }}
        />
      )}
    </div>
  );
}
