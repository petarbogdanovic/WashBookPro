"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import {
  cancelReservation,
  type TerminalReservation,
  type ReservationStatus,
  type Wash,
} from "@/lib/terminal-api";
import { logout } from "@/lib/auth";
import { formatDateSr, formatTimeSr } from "@/lib/date-format";
import CalendarDialog from "./CalendarDialog";
import CancelDialog from "./CancelDialog";
import ReservationCard, { type DayMode } from "./ReservationCard";
import NewReservationDialog from "./NewReservationDialog";
import TerminalHeader from "./TerminalHeader";
import WashCard from "./WashCard";
import WashEntry from "./WashEntry";
import { useTerminalDay } from "./useTerminalDay";

interface Props {
  slug: string;
}

const COLUMNS: { label: string; statuses: ReservationStatus[]; washStatus?: Wash["status"] }[] = [
  { label: "Zakazano", statuses: [0, 1] },
  { label: "U toku", statuses: [2], washStatus: 0 },
  { label: "Završeno", statuses: [3], washStatus: 1 },
];

const NOTICE_MS = 5_000;

export default function TerminalView({ slug }: Props) {
  const router = useRouter();
  const { today, date, items, washes, failed, reload, retry, goTo, step } = useTerminalDay();
  const [newReservationOpen, setNewReservationOpen] = useState(false);
  // The open wash entry; `reservation` is null for a car without one.
  const [entry, setEntry] = useState<{ reservation: TerminalReservation | null } | null>(null);
  const [started, setStarted] = useState<Wash | null>(null);
  // A repeat answered with a wash under another name; stays until closed.
  const [otherName, setOtherName] = useState<Wash | null>(null);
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

  function handleCancel(r: TerminalReservation) {
    setToCancelId(null);
    runAction(r, () => cancelReservation(r.id), "Greška pri otkazivanju");
  }

  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => setStarted(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [started]);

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
        onStart={(target) => {
          setStarted(null);
          setEntry({ reservation: target });
        }}
        onCancel={(target) => setToCancelId(target.id)}
      />
    );
  }

  // A reservation with a wash is shown once, as the wash. A voided wash does not
  // count: the reservation then shows by its own status again.
  const linked = new Set(washes?.filter((w) => w.status !== 2).map((w) => w.reservationId));
  const open = items?.filter((r) => !linked.has(r.id)) ?? [];
  const dropped = open.filter((r) => r.status === 4 || r.status === 5);
  const voided = washes?.filter((w) => w.status === 2) ?? [];

  function washCard(w: Wash) {
    const customer = items?.find((r) => r.id === w.reservationId)?.customer.name;
    return <WashCard key={w.id} wash={w} date={date!} customerName={customer} />;
  }

  return (
    <div className="min-h-screen bg-[var(--wb-bg)] text-[var(--wb-fg)]">
      <TerminalHeader
        date={date}
        today={today}
        onStep={step}
        onToday={() => today && goTo(today)}
        onOpenCalendar={() => setCalendarOpen(true)}
        onNewWash={() => {
          setStarted(null);
          setEntry({ reservation: null });
        }}
        onNewReservation={() => setNewReservationOpen(true)}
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

        {items === null || washes === null ? (
          !failed && (
            <p className="flex h-64 items-center justify-center text-xl text-[var(--wb-muted)]">Učitavanje...</p>
          )
        ) : (
          <div data-testid="day-content">
            {items.length === 0 && washes.length === 0 ? (
              <p className="flex h-64 items-center justify-center rounded-2xl border border-dashed border-[var(--wb-border-strong)] text-xl text-[var(--wb-muted)]">
                Nema rezervacija za ovaj dan
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-3">
                  {COLUMNS.map(({ label, statuses, washStatus }) => {
                    const column = open.filter((r) => statuses.includes(r.status));
                    const washed = washes.filter((w) => w.status === washStatus);
                    return (
                      <section key={label} aria-label={label} className="min-w-0 space-y-3">
                        <h2 className="flex items-center gap-2 font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-muted)]">
                          {label}
                          <span className="rounded-full border border-[var(--wb-border-strong)] px-2.5">
                            {washed.length + column.length}
                          </span>
                        </h2>
                        {washed.map(washCard)}
                        {column.map(card)}
                      </section>
                    );
                  })}
                </div>

                {dropped.length + voided.length > 0 && (
                  <section aria-label="Otkazano / nije došao" className="mt-8 space-y-3">
                    <h2 className="font-mono text-base uppercase tracking-widest text-[var(--wb-muted)]">
                      Otkazano / nije došao{voided.length > 0 && " / stornirano"}
                    </h2>
                    <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-3">
                      {voided.map(washCard)}
                      {dropped.map(card)}
                    </div>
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

      {newReservationOpen && date && (
        <NewReservationDialog
          slug={slug}
          date={date}
          onClose={() => setNewReservationOpen(false)}
          onSuccess={() => {
            setNewReservationOpen(false);
            reload();
          }}
        />
      )}

      {entry && (
        <WashEntry
          slug={slug}
          reservation={entry.reservation}
          onClose={() => {
            setEntry(null);
            // An unanswered attempt may have been saved.
            reload();
          }}
          onStarted={(wash, confirmedBy) => {
            setEntry(null);
            if (wash.startedBy.id === confirmedBy.id) setStarted(wash);
            else setOtherName(wash);
            reload();
          }}
        />
      )}

      {otherName && (
        <div
          role="alert"
          className="fixed inset-x-4 bottom-6 z-40 mx-auto flex max-w-xl items-center gap-4 rounded-2xl border-2 border-[var(--wb-warning)] bg-[var(--wb-surface)] py-3 pr-3 pl-5"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xl font-semibold text-[var(--wb-warning)]">
              Ovo pranje je već zapisano na ime {otherName.startedBy.name}.
            </p>
            <p className="font-mono text-3xl font-semibold break-all">{otherName.plateNumber}</p>
          </div>
          <button
            onClick={() => setOtherName(null)}
            aria-label="Zatvori poruku"
            className="flex size-16 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)]"
          >
            <X className="size-8" />
          </button>
        </div>
      )}

      {started && (
        <div
          role="status"
          className="pointer-events-none fixed inset-x-4 bottom-6 z-40 mx-auto max-w-xl rounded-2xl bg-[var(--wb-success)] px-6 py-4 text-center text-[var(--wb-on-success)]"
        >
          <p className="text-lg font-semibold">Pranje je počelo</p>
          <p className="font-mono text-3xl font-semibold break-all">{started.plateNumber}</p>
          <p className="text-xl">{started.startedBy.name}</p>
        </div>
      )}
    </div>
  );
}
