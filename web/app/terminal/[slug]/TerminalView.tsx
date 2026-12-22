"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import {
  updateReservationStatus,
  cancelReservation,
  type TerminalReservation,
  type ReservationStatus,
} from "@/lib/terminal-api";
import { logout } from "@/lib/auth";
import { formatDateSr, formatTimeSr } from "@/lib/date-format";
import CalendarDialog from "./CalendarDialog";
import CancelDialog from "./CancelDialog";
import ReservationCard, { type DayMode } from "./ReservationCard";
import TerminalHeader from "./TerminalHeader";
import WalkInDialog from "./WalkInDialog";
import { useTerminalDay } from "./useTerminalDay";

interface Props {
  slug: string;
}

const COLUMNS: { label: string; statuses: ReservationStatus[] }[] = [
  { label: "Zakazano", statuses: [0, 1] },
  { label: "U toku", statuses: [2] },
  { label: "Završeno", statuses: [3] },
];

export default function TerminalView({ slug }: Props) {
  const router = useRouter();
  const { today, date, items, failed, reload, retry, goTo, step } = useTerminalDay();
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [toCancelId, setToCancelId] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // Kept across day changes: the worker must learn that an action did not happen.
  const [actionErrors, setActionErrors] = useState<{ key: number; message: string }[]>([]);
  const errorKey = useRef(0);

  const mode: DayMode = !date || !today || date === today ? "today" : date < today ? "past" : "future";

  async function runAction(r: TerminalReservation, action: () => Promise<void>, failure: string) {
    setBusy((current) => new Set(current).add(r.id));
    setActionErrors([]);
    try {
      await action();
    } catch {
      const when = formatDateSr(new Date(r.startsAt), { weekday: true, timeZone: "Europe/Belgrade" });
      const message = `${failure}: ${r.customer.name}, ${when} u ${formatTimeSr(r.startsAt)}`;
      const key = ++errorKey.current;
      setActionErrors((current) => [...current, { key, message }]);
    }
    // Also after a failure: the reservation may have changed elsewhere.
    await reload();
    setBusy((current) => {
      const next = new Set(current);
      next.delete(r.id);
      return next;
    });
  }

  function handleStatusChange(id: string, status: ReservationStatus) {
    const r = items?.find((item) => item.id === id);
    if (r) runAction(r, () => updateReservationStatus(id, status), "Greška pri promeni statusa");
  }

  function handleCancel(r: TerminalReservation) {
    setToCancelId(null);
    runAction(r, () => cancelReservation(r.id), "Greška pri otkazivanju");
  }

  // Read from the current list: polling may have moved the reservation on.
  const cancelTarget =
    mode === "past" ? undefined : items?.find((r) => r.id === toCancelId && (r.status === 0 || r.status === 1));
  if (toCancelId !== null && !cancelTarget) setToCancelId(null);

  function handleLogout() {
    logout();
    router.push("/login");
  }

  function card(r: TerminalReservation) {
    return (
      <ReservationCard
        key={r.id}
        reservation={r}
        mode={mode}
        loading={busy.has(r.id)}
        onStatusChange={handleStatusChange}
        onCancel={(target) => setToCancelId(target.id)}
      />
    );
  }

  const dropped = items?.filter((r) => r.status === 4 || r.status === 5) ?? [];

  return (
    <div className="min-h-screen bg-[var(--wb-bg)] text-[var(--wb-fg)]">
      <TerminalHeader
        date={date}
        today={today}
        onStep={step}
        onToday={() => today && goTo(today)}
        onOpenCalendar={() => setCalendarOpen(true)}
        onWalkIn={() => setWalkInOpen(true)}
        onLogout={handleLogout}
      />

      {actionErrors.length > 0 && (
        <div className="sticky top-0 z-40 max-h-[50dvh] space-y-2 overflow-y-auto bg-[var(--wb-bg)] px-6 pt-3">
          {actionErrors.map(({ key, message }) => (
            <div
              key={key}
              role="alert"
              className="flex items-center gap-3 rounded-xl border-2 border-[var(--wb-danger)] bg-[var(--wb-surface)] py-1 pr-1 pl-4"
            >
              <p className="min-w-0 flex-1 text-lg font-semibold text-[var(--wb-danger)]">{message}</p>
              <button
                onClick={() => setActionErrors((current) => current.filter((e) => e.key !== key))}
                aria-label="Zatvori poruku"
                className="flex size-14 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)]"
              >
                <X className="size-7" />
              </button>
            </div>
          ))}
        </div>
      )}

      <main className="space-y-4 px-6 py-6">
        {mode === "past" && (
          <p className="rounded-xl border-2 border-[var(--wb-warning)] bg-[var(--wb-surface)] px-4 py-3 text-lg font-semibold text-[var(--wb-warning)]">
            Prošli dan, samo pregled
          </p>
        )}

        {failed && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-[var(--wb-danger)] bg-[var(--wb-surface)] px-4 py-3"
          >
            <p className="text-lg text-[var(--wb-danger)]">Greška pri učitavanju rezervacija.</p>
            <button
              onClick={retry}
              className="min-h-14 rounded-xl bg-[var(--wb-accent)] px-6 text-lg font-semibold text-[var(--wb-on-accent)]"
            >
              Pokušaj ponovo
            </button>
          </div>
        )}

        {items === null ? (
          !failed && (
            <p className="flex h-64 items-center justify-center text-xl text-[var(--wb-muted)]">Učitavanje...</p>
          )
        ) : (
          <div data-testid="day-content">
            {items.length === 0 ? (
              <p className="flex h-64 items-center justify-center rounded-2xl border border-dashed border-[var(--wb-border-strong)] text-xl text-[var(--wb-muted)]">
                Nema rezervacija za ovaj dan
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-3">
                  {COLUMNS.map(({ label, statuses }) => {
                    const column = items.filter((r) => statuses.includes(r.status));
                    return (
                      <section key={label} aria-label={label} className="min-w-0 space-y-3">
                        <h2 className="flex items-center gap-2 font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-muted)]">
                          {label}
                          <span className="rounded-full border border-[var(--wb-border-strong)] px-2.5">
                            {column.length}
                          </span>
                        </h2>
                        {column.map(card)}
                      </section>
                    );
                  })}
                </div>

                {dropped.length > 0 && (
                  <section aria-label="Otkazano / nije došao" className="mt-8 space-y-3">
                    <h2 className="font-mono text-base uppercase tracking-widest text-[var(--wb-muted)]">
                      Otkazano / nije došao
                    </h2>
                    <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-3">{dropped.map(card)}</div>
                  </section>
                )}
              </>
            )}
          </div>
        )}
      </main>

      {calendarOpen && date && today && (
        <CalendarDialog
          date={date}
          today={today}
          onPick={(picked) => {
            setCalendarOpen(false);
            goTo(picked);
          }}
          onClose={() => setCalendarOpen(false)}
        />
      )}

      {cancelTarget && (
        <CancelDialog
          reservation={cancelTarget}
          onConfirm={() => handleCancel(cancelTarget)}
          onClose={() => setToCancelId(null)}
        />
      )}

      {walkInOpen && (
        <WalkInDialog
          slug={slug}
          onClose={() => setWalkInOpen(false)}
          onSuccess={() => {
            setWalkInOpen(false);
            reload();
          }}
        />
      )}
    </div>
  );
}
