"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { ApiError } from "@/lib/api";
import {
  cancelReservation,
  markNoShow,
  type TerminalReservation,
  type ReservationStatus,
  type TerminalWorker,
  type Wash,
} from "@/lib/terminal-api";
import { signOut } from "@/lib/auth";
import { useTenant } from "@/lib/useTenant";
import { belgradeDateString, formatDateSr, formatTimeSr } from "@/lib/date-format";
import AddExtraPanel, { type AddTarget } from "./AddExtraPanel";
import CalendarDialog from "./CalendarDialog";
import CancelDialog from "./CancelDialog";
import ChargePanel, { type ChargeKind, type ChargeTarget } from "./ChargePanel";
import ReservationCard, { type DayMode } from "./ReservationCard";
import NewReservationDialog from "./NewReservationDialog";
import PendingBar from "./PendingBar";
import { findPending, pendingKey, removePending, type PendingExtra, type PendingItem } from "./pending";
import TerminalHeader from "./TerminalHeader";
import WashCard from "./WashCard";
import WashEntry from "./WashEntry";
import { formatRsd, PAYMENT } from "./money";
import { hasEntryData, loadEntryData } from "./useEntryData";
import { usePending } from "./usePending";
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
  const { tenant } = useTenant(slug);
  const { today, now, offline, date, items, washes, failed, reload, retry, goTo, step } = useTerminalDay();
  const [newReservationOpen, setNewReservationOpen] = useState(false);
  // The open wash entry; `reservation` is null for a car without one.
  const [entry, setEntry] = useState<{
    reservation: TerminalReservation | null;
    resumed: PendingItem | null;
  } | null>(null);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [charge, setCharge] = useState<ChargeTarget | null>(null);
  const [adding, setAdding] = useState<AddTarget | null>(null);
  const [addKey, setAddKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ title: string; plate: string; lines: string[] } | null>(null);
  // A repeat answered with something unexpected; stays until closed.
  const [warning, setWarning] = useState<{ message: string; plate: string } | null>(null);
  const [noShowId, setNoShowId] = useState<string | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [toCancelId, setToCancelId] = useState<string | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // Kept across day changes: the worker must learn that an action did not happen.
  const [actionErrors, setActionErrors] = useState<{ key: number; message: string }[]>([]);
  const errorKey = useRef(0);

  const pending = usePending({
    slug,
    today,
    date,
    washes,
    openKey: charge
      ? `${charge.kind}:${charge.washId}`
      : adding
        ? addKey
        : entry && entryId
          ? `start:${entryId}`
          : null,
  });

  const mode: DayMode = !date || !today || date === today ? "today" : date < today ? "past" : "future";

  async function runAction(r: TerminalReservation, action: () => Promise<void>, failure: string) {
    setBusy((current) => new Set(current).add(r.id));
    setActionErrors([]);
    try {
      await action();
    } catch (err) {
      const when = formatDateSr(new Date(r.startsAt), { weekday: true, timeZone: "Europe/Belgrade" });
      // The server's own explanation, where the caller has no better words.
      const reason = !failure && err instanceof ApiError && err.status > 0 && err.status < 500 ? err.message : null;
      const which = `${r.customer.name}, ${when} u ${formatTimeSr(r.startsAt)}`;
      const message = reason ? `${reason} (${which})` : `${failure || "Greška pri označavanju"}: ${which}`;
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

  function handleNoShow(r: TerminalReservation) {
    setNoShowId(null);
    runAction(r, () => markNoShow(r.id), "");
  }

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // An unsent start of the same reservation is continued, so it is not sent twice.
  function openEntry(reservation: TerminalReservation | null, resumed: PendingItem | null) {
    setNotice(null);
    setEntryId(resumed?.washId ?? null);
    setEntry({
      reservation,
      resumed:
        resumed ??
        pending.items.find(
          (i) =>
            i.kind === "start" && reservation && i.reservationId === reservation.id && !pending.conflicts[pendingKey(i)],
        ) ??
        null,
    });
  }

  function openCharge(kind: ChargeKind, washId: string) {
    setNotice(null);
    setCharge({
      kind,
      washId,
      wash: washes?.find((w) => w.id === washId) ?? null,
      resumed: findPending(slug, `${kind}:${washId}`) ?? null,
    });
  }

  function openAdd(washId: string, resumed: PendingItem | null) {
    setNotice(null);
    setAddKey(resumed ? pendingKey(resumed) : null);
    setAdding({ washId, wash: washes?.find((w) => w.id === washId) ?? null, resumed });
  }

  function openPending(item: PendingItem) {
    if (item.kind === "extra") return openAdd(item.washId, item);
    if (item.kind !== "start") return openCharge(item.kind, item.washId);
    openEntry(items?.find((r) => r.id === item.reservationId) ?? null, item);
  }

  // A repeat is answered with the wash as it is now.
  function extraSent(wash: Wash, extra: PendingExtra, confirmedBy: TerminalWorker) {
    setAdding(null);
    const plate = wash.plateNumber;
    const added = wash.extras?.find((x) => x.id === extra.id);
    if (wash.status === 2) {
      setWarning({ message: "Pranje je stornirano, unesite novo.", plate });
    } else if (!added) {
      setWarning({ message: `Usluga ${extra.name} nije upisana. Proverite karticu.`, plate });
    } else if (added.addedBy.id !== confirmedBy.id) {
      setWarning({ message: `Ova usluga je već zapisana na ime ${added.addedBy.name}.`, plate });
    } else {
      setNotice({
        title: "Usluga je dodata",
        plate,
        lines: [`+ ${added.service.name} ${formatRsd(added.priceRsd)}`, `Dodato: ${added.addedBy.name}`],
      });
    }
    reload();
  }

  function charged(kind: ChargeKind, wash: Wash, confirmedBy: TerminalWorker, missing: string[]) {
    setCharge(null);
    const by = wash.completedBy;
    if (missing.length > 0) {
      setWarning({ message: `Nije upisano: ${missing.join(", ")}. Proverite karticu.`, plate: wash.plateNumber });
    } else if (kind === "finish" && by && by.id !== confirmedBy.id) {
      setWarning({ message: `Ova naplata je već zapisana na ime ${by.name}.`, plate: wash.plateNumber });
    } else {
      setNotice({
        title: kind === "finish" ? "Naplaćeno" : "Ispravljeno",
        plate: wash.plateNumber,
        lines: [`${formatRsd(wash.priceRsd!)} · ${PAYMENT[wash.paymentMethod!]}`, confirmedBy.name],
      });
    }
    reload();
  }

  // A repeat is answered with the wash as it is now, which may be voided or charged.
  function startSent(wash: Wash, confirmedBy: TerminalWorker) {
    setEntry(null);
    const plate = wash.plateNumber;
    if (wash.status === 2) {
      setWarning({ message: "Pranje je stornirano, unesite novo.", plate });
    } else if (wash.status === 1) {
      setWarning({ message: "Pranje je već naplaćeno.", plate });
    } else if (wash.startedBy.id !== confirmedBy.id) {
      setWarning({ message: `Ovo pranje je već zapisano na ime ${wash.startedBy.name}.`, plate });
    } else {
      setNotice({ title: "Pranje je počelo", plate, lines: [wash.startedBy.name] });
    }
    reload();
  }

  // The lists for an entry or a charge, loaded with the day: they are then at
  // hand if the connection drops before a panel is opened.
  useEffect(() => {
    if (washes && !hasEntryData(slug)) loadEntryData(slug).catch(() => {});
  }, [slug, washes]);

  // Read from the current list: polling may have moved the reservation on.
  const cancelTarget =
    mode === "past" ? undefined : items?.find((r) => r.id === toCancelId && (r.status === 0 || r.status === 1));
  if (toCancelId !== null && !cancelTarget) setToCancelId(null);
  const noShowTarget =
    mode === "today" ? items?.find((r) => r.id === noShowId && (r.status === 0 || r.status === 1)) : undefined;
  if (noShowId !== null && !noShowTarget) setNoShowId(null);

  async function handleLogout() {
    await signOut();
    router.push("/login");
  }

  function card(r: TerminalReservation) {
    return (
      <ReservationCard
        key={r.id}
        reservation={r}
        mode={mode}
        loading={busy.has(r.id)}
        now={now}
        onStart={(target) => openEntry(target, null)}
        onCancel={(target) => setToCancelId(target.id)}
        onNoShow={(target) => setNoShowId(target.id)}
      />
    );
  }

  // A reservation with a wash is shown once, as the wash. A voided wash does not
  // count: the reservation then shows by its own status again.
  const linked = new Set(washes?.filter((w) => w.status !== 2).map((w) => w.reservationId));
  const open = items?.filter((r) => !linked.has(r.id)) ?? [];
  const dropped = open.filter((r) => r.status === 4 || r.status === 5);
  const voided = washes?.filter((w) => w.status === 2) ?? [];

  // For the warning that added services run into the next reservation.
  const bookings = date === today ? open.filter((r) => r.status === 0 || r.status === 1) : [];

  function washCard(w: Wash) {
    const customer = items?.find((r) => r.id === w.reservationId)?.customer.name;
    // Past days are read-only; a correction is only for money taken today.
    const finish = mode === "today" && w.status === 0;
    const correct =
      mode === "today" && w.status === 1 && w.completedAt !== null && belgradeDateString(new Date(w.completedAt)) === today;
    return (
      <WashCard
        key={w.id}
        wash={w}
        date={date!}
        customerName={customer}
        onFinish={finish ? () => openCharge("finish", w.id) : undefined}
        onAdd={finish ? () => openAdd(w.id, null) : undefined}
        onCorrect={correct ? () => openCharge("correct", w.id) : undefined}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--wb-bg)] text-[var(--wb-fg)]">
      <TerminalHeader
        slug={slug}
        wash={tenant}
        date={date}
        today={today}
        onStep={step}
        onToday={() => today && goTo(today)}
        onOpenCalendar={() => setCalendarOpen(true)}
        onNewWash={() => openEntry(null, null)}
        onNewReservation={() => setNewReservationOpen(true)}
        onLogout={handleLogout}
      />

      {(offline || actionErrors.length > 0) && (
        <div className="sticky top-0 z-40 max-h-[50dvh] space-y-2 overflow-y-auto bg-[var(--wb-bg)] px-6 pt-3">
          {offline && (
            <p
              role="alert"
              className="rounded-xl border-2 border-[var(--wb-danger)] bg-[var(--wb-danger)] px-4 py-3 text-xl font-semibold text-[var(--wb-on-danger)]"
            >
              Nema veze sa serverom. Ništa se ne šalje samo, svaki unos se potvrđuje <span className="whitespace-nowrap">PIN-om</span>.
            </p>
          )}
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
        <PendingBar
          items={pending.items}
          conflicts={pending.conflicts}
          onOpen={openPending}
          onRemove={(item) => removePending(slug, pendingKey(item))}
        />

        {pending.resolved.map(({ key, message }) => (
          <div
            key={key}
            role="status"
            className="flex items-center gap-3 rounded-xl border-2 border-[var(--wb-success)] bg-[var(--wb-surface)] py-1 pr-1 pl-4"
          >
            <p className="min-w-0 flex-1 text-lg font-semibold">{message}</p>
            <button
              type="button"
              onClick={() => pending.dismiss(key)}
              aria-label="Zatvori poruku"
              className="flex size-14 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)]"
            >
              <X className="size-7" />
            </button>
          </div>
        ))}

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
          title="Otkazati rezervaciju?"
          confirmLabel="Da, otkaži"
          onConfirm={() => handleCancel(cancelTarget)}
          onClose={() => setToCancelId(null)}
        />
      )}

      {noShowTarget && (
        <CancelDialog
          reservation={noShowTarget}
          title="Klijent nije došao?"
          confirmLabel="Da, nije došao"
          onConfirm={() => handleNoShow(noShowTarget)}
          onClose={() => setNoShowId(null)}
        />
      )}

      {newReservationOpen && date && today && (
        <NewReservationDialog
          slug={slug}
          date={date}
          today={today}
          onClose={() => {
            setNewReservationOpen(false);
            // An unanswered attempt may have been saved.
            reload();
          }}
          onSuccess={() => {
            setNewReservationOpen(false);
            reload();
          }}
        />
      )}

      {entry && today && (
        <WashEntry
          slug={slug}
          reservation={entry.reservation}
          resumed={entry.resumed}
          today={today}
          onId={setEntryId}
          onClose={() => {
            setEntry(null);
            // An unanswered attempt may have been saved.
            reload();
          }}
          onStarted={startSent}
        />
      )}

      {adding && today && (
        <AddExtraPanel
          {...adding}
          current={washes?.find((w) => w.id === adding.washId) ?? null}
          slug={slug}
          today={today}
          bookings={bookings}
          onKey={setAddKey}
          onRefresh={reload}
          onClose={() => {
            setAdding(null);
            reload();
          }}
          onSent={extraSent}
        />
      )}

      {charge && today && (
        <ChargePanel
          {...charge}
          current={washes?.find((w) => w.id === charge.washId) ?? null}
          slug={slug}
          today={today}
          bookings={bookings}
          onRefresh={reload}
          onClose={() => {
            setCharge(null);
            reload();
          }}
          onSent={(wash, confirmedBy, missing) => charged(charge.kind, wash, confirmedBy, missing)}
        />
      )}

      {warning && (
        <div
          role="alert"
          className="fixed inset-x-4 bottom-6 z-40 mx-auto flex max-w-xl items-center gap-4 rounded-2xl border-2 border-[var(--wb-warning)] bg-[var(--wb-surface)] py-3 pr-3 pl-5"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xl font-semibold text-[var(--wb-warning)]">
              {warning.message}
            </p>
            <p className="font-mono text-3xl font-semibold break-all">{warning.plate}</p>
          </div>
          <button
            onClick={() => setWarning(null)}
            aria-label="Zatvori poruku"
            className="flex size-16 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)]"
          >
            <X className="size-8" />
          </button>
        </div>
      )}

      {notice && (
        <div role="status" className="fixed inset-x-4 bottom-6 z-40 mx-auto max-w-xl">
          {/* Takes the tap, so nothing hidden under it is pressed. */}
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="block w-full rounded-2xl bg-[var(--wb-success)] px-6 py-4 text-center text-[var(--wb-on-success)]"
          >
            <span className="block text-lg font-semibold">{notice.title}</span>
            <span className="block font-mono text-3xl font-semibold break-all">{notice.plate}</span>
            {notice.lines.map((line) => (
              <span key={line} className="block text-xl">
                {line}
              </span>
            ))}
          </button>
        </div>
      )}
    </div>
  );
}
