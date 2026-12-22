"use client";

import { useCallback, useRef, useState } from "react";
import { X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api";
import {
  startWash,
  type TerminalReservation,
  type TerminalSession,
  type TerminalWorker,
  type Wash,
} from "@/lib/terminal-api";
import { formatTimeSr } from "@/lib/date-format";
import { PinPad, WorkerCircles } from "./PinPanel";
import { normalizePlate, plateError } from "./plate";
import { useEntryData } from "./useEntryData";
import { useWorkerSession } from "./useWorkerSession";
import { newWashId } from "./washId";

interface Props {
  slug: string;
  // Set when the wash starts from a reservation.
  reservation: TerminalReservation | null;
  onClose: () => void;
  // `confirmedBy` entered the PIN; the wash may be under another name.
  onStarted: (wash: Wash, confirmedBy: TerminalWorker) => void;
}

const panel = "rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4";
const eyebrow = "mb-2 block font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-muted)]";
const tile = (selected: boolean) =>
  `flex min-w-0 flex-col items-start justify-center rounded-xl border-2 px-4 py-2 text-left ${
    selected
      ? "border-[var(--wb-accent)] bg-[var(--wb-accent)] text-[var(--wb-on-accent)]"
      : "border-[var(--wb-border-strong)] bg-[var(--wb-surface)]"
  }`;

export default function WashEntry({ slug, reservation, onClose, onStarted }: Props) {
  const { data, failed, reload } = useEntryData(slug);
  // One id per entry: every retry sends it again, so nothing is recorded twice.
  const [washId] = useState(newWashId);
  const [plate, setPlate] = useState(() => reservation?.plateNumber?.toUpperCase() ?? "");
  const [serviceChoice, setServiceId] = useState(reservation?.service.id ?? "");
  const [bayChoice, setBayId] = useState(reservation?.bay.id ?? "");
  const [picked, setPicked] = useState<TerminalWorker | null>(null);
  const [locks, setLocks] = useState<Record<string, number>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The request whose outcome is unknown, if the token may still retry it.
  const [retryKey, setRetryKey] = useState<string | null>(null);
  // Some attempt may have been saved although no answer arrived.
  const unconfirmed = useRef(false);
  const [conflict, setConflict] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  const { session, signIn, signOut } = useWorkerSession(() => {
    if (picked) setMessage("Odjavljeni ste zbog mirovanja. Izaberite svoj krug.");
    setPicked(null);
    setRetryKey(null);
  });

  const services = data?.services ?? [];
  const bays = data?.bays ?? [];
  const serviceId = services.some((s) => s.id === serviceChoice) ? serviceChoice : "";
  const bayId = bays.some((b) => b.id === bayChoice) ? bayChoice : bays.length === 1 ? bays[0].id : "";
  const requestKey = JSON.stringify([normalizePlate(plate), serviceId, bayId]);
  const canRetry = session !== null && retryKey === requestKey;
  const liveError = plateError(plate, reservation !== null && plate !== "");

  function missing(): string | null {
    if (!plate.trim()) return "Unesite tablicu.";
    const invalid = plateError(plate, true);
    if (invalid) return invalid;
    if (!serviceId) return "Izaberite uslugu.";
    if (!bayId) return "Izaberite boks.";
    return null;
  }

  // The token is only for retrying the same start: a change drops it.
  function edited() {
    signOut();
    setRetryKey(null);
    setMessage(null);
    setConflict(false);
  }

  function toCircles() {
    signOut();
    setRetryKey(null);
    setPicked(null);
    setMessage(null);
  }

  function pick(worker: TerminalWorker) {
    const problem = missing();
    setMessage(problem);
    if (!problem) setPicked(worker);
  }

  // Closing drops the id, so an unanswered send is worth a warning.
  function requestClose() {
    if (unconfirmed.current) setConfirmClose(true);
    else onClose();
  }

  async function send(current: TerminalSession) {
    setBusy(true);
    setMessage(null);
    setConflict(false);
    try {
      const wash = await startWash(
        { id: washId, reservationId: reservation?.id ?? null, bayId, serviceId, plateNumber: plate.trim() },
        current.token,
      );
      signOut();
      onStarted(wash, current.worker);
      return;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 0 || status >= 500) {
        unconfirmed.current = true;
        setRetryKey(requestKey);
        setMessage("Nema veze sa serverom. Podaci su sačuvani.");
      } else {
        signOut();
        setRetryKey(null);
        if (status === 401) {
          setMessage("Prijava je istekla. Unesite PIN ponovo.");
        } else {
          setMessage((err as ApiError).message);
          setPicked(null);
          if (status === 409 && unconfirmed.current) setConflict(true);
          if (status === 403 || status === 404) reload();
        }
      }
    }
    setBusy(false);
  }

  async function submitPin(pin: string) {
    if (!picked) return;
    const problem = missing();
    if (problem) {
      setMessage(problem);
      return;
    }
    setBusy(true);
    setMessage(null);
    let next: TerminalSession | null = null;
    try {
      next = await signIn(picked.id, pin);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const body = err instanceof ApiError ? err.data : undefined;
      if (status === 403 && typeof body?.attemptsLeft === "number") {
        setMessage(`${(err as ApiError).message} Preostalo pokušaja: ${body.attemptsLeft}.`);
      } else if (status === 429 && typeof body?.retryAfterSeconds === "number") {
        const until = Date.now() + body.retryAfterSeconds * 1000;
        setLocks((current) => ({ ...current, [picked.id]: until }));
      } else if (status === 0 || status >= 500) {
        setMessage("Nema veze sa serverom. Unesite PIN ponovo.");
      } else {
        setMessage((err as ApiError).message);
        if (status === 404) {
          setPicked(null);
          reload();
        }
      }
    }
    if (next) await send(next);
    else setBusy(false);
  }

  const lockedUntil = picked ? (locks[picked.id] ?? null) : null;
  const unlock = useCallback(() => {
    if (!picked) return;
    setLocks((current) => {
      const rest = { ...current };
      delete rest[picked.id];
      return rest;
    });
  }, [picked]);

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && requestClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        // The plate field is not there yet (data is loading); it focuses itself.
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-y-auto rounded-none bg-[var(--wb-bg)] p-0 text-base text-[var(--wb-fg)] ring-0 sm:max-w-none"
      >
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--wb-border)] bg-[var(--wb-surface)] px-6 py-3">
          <div className="min-w-0">
            <DialogTitle className="text-2xl font-bold">Novo pranje</DialogTitle>
            {reservation && (
              <p className="mt-1 text-lg break-words">
                Rezervacija u {formatTimeSr(reservation.startsAt)}: <strong>{reservation.customer.name}</strong>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={requestClose}
            disabled={busy}
            aria-label="Zatvori"
            className="flex size-16 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)] disabled:opacity-40"
          >
            <X className="size-8" />
          </button>
        </header>

        {failed ? (
          <div
            role="alert"
            className="m-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-[var(--wb-danger)] bg-[var(--wb-surface)] px-4 py-3"
          >
            <p className="text-lg text-[var(--wb-danger)]">Greška pri učitavanju podataka.</p>
            <button
              type="button"
              onClick={reload}
              className="min-h-16 rounded-xl bg-[var(--wb-accent)] px-6 text-lg font-semibold text-[var(--wb-on-accent)]"
            >
              Pokušaj ponovo
            </button>
          </div>
        ) : !data ? (
          <p className="flex h-64 items-center justify-center text-xl text-[var(--wb-muted)]">Učitavanje...</p>
        ) : (
          <div className="grid grid-cols-1 items-start gap-4 p-4 min-[1000px]:grid-cols-[minmax(0,1fr)_420px]">
            <fieldset disabled={busy} className="min-w-0 space-y-4">
              <div>
                <label htmlFor="wash-plate" className={eyebrow}>
                  Tablica
                </label>
                <input
                  id="wash-plate"
                  // Only when there is something to type: the keyboard covers half the tablet.
                  autoFocus={!reservation?.plateNumber || liveError !== null}
                  value={plate}
                  onChange={(e) => {
                    // Upper case in place, so the cursor stays where it was.
                    const input = e.target;
                    const { selectionStart, selectionEnd } = input;
                    input.value = input.value.toUpperCase();
                    input.setSelectionRange(selectionStart, selectionEnd);
                    setPlate(input.value);
                    edited();
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  autoCapitalize="characters"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="done"
                  maxLength={24}
                  placeholder="npr. BG 123-AB"
                  aria-invalid={liveError !== null}
                  aria-describedby="wash-plate-error"
                  className="h-20 w-full rounded-xl border-2 border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-4 font-mono text-4xl font-semibold tracking-wider placeholder:text-2xl placeholder:font-normal placeholder:tracking-normal placeholder:text-[var(--wb-muted)] aria-invalid:border-[var(--wb-danger)]"
                />
                <p id="wash-plate-error" className="mt-1 text-lg font-semibold text-[var(--wb-danger)]">
                  {liveError}
                </p>
              </div>

              <div role="group" aria-label="Usluga">
                <p className={eyebrow}>Usluga</p>
                {services.length === 0 ? (
                  <p className="text-lg text-[var(--wb-muted)]">Nema aktivnih usluga.</p>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    {services.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        aria-pressed={s.id === serviceId}
                        onClick={() => {
                          setServiceId(s.id);
                          edited();
                        }}
                        className={`min-h-20 ${tile(s.id === serviceId)}`}
                      >
                        <span className="text-lg font-semibold break-words">{s.name}</span>
                        <span className="font-mono">{s.priceRsd.toLocaleString("sr-Latn-RS")} RSD</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div role="group" aria-label="Boks">
                <p className={eyebrow}>Boks</p>
                {bays.length === 0 ? (
                  <p className="text-lg text-[var(--wb-muted)]">Nema aktivnih bokseva.</p>
                ) : (
                  <div className="grid grid-cols-3 gap-3">
                    {bays.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        aria-pressed={b.id === bayId}
                        onClick={() => {
                          setBayId(b.id);
                          edited();
                        }}
                        className={`min-h-16 text-lg font-semibold ${tile(b.id === bayId)}`}
                      >
                        {b.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </fieldset>

            <section aria-label="Ko pere" className={panel}>
              {canRetry ? (
                <div className="space-y-4">
                  <p role="alert" className="text-xl font-semibold text-[var(--wb-danger)]">
                    {message ?? "Slanje..."}
                  </p>
                  <p className="text-lg">{session.worker.name}</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => send(session)}
                    className="min-h-20 w-full rounded-xl bg-[var(--wb-accent)] text-xl font-semibold text-[var(--wb-on-accent)] disabled:opacity-50"
                  >
                    {busy ? "Slanje..." : "Pokušaj ponovo"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={toCircles}
                    className="min-h-16 w-full rounded-xl border border-[var(--wb-border-strong)] text-lg font-semibold disabled:opacity-50"
                  >
                    Drugi radnik
                  </button>
                </div>
              ) : picked ? (
                <PinPad
                  key={picked.id}
                  worker={picked}
                  message={
                    lockedUntil !== null
                      ? "Previše pogrešnih pokušaja. Sačekajte pa pokušajte ponovo."
                      : message
                  }
                  lockedUntil={lockedUntil}
                  busy={busy}
                  onLockExpired={unlock}
                  onBack={toCircles}
                  onSubmit={submitPin}
                />
              ) : (
                <>
                  <p className={eyebrow}>Ko pere</p>
                  {message && (
                    <p role="alert" className="mb-3 text-lg font-semibold text-[var(--wb-danger)]">
                      {message}
                    </p>
                  )}
                  {conflict && (
                    <div className="mb-4 space-y-3">
                      <p className="text-lg">
                        Prethodno slanje je možda već zapisano. Proverite kolonu „U toku“ pre novog unosa.
                      </p>
                      <button
                        type="button"
                        onClick={onClose}
                        className="min-h-16 w-full rounded-xl bg-[var(--wb-accent)] text-lg font-semibold text-[var(--wb-on-accent)]"
                      >
                        Zatvori i proveri
                      </button>
                    </div>
                  )}
                  <WorkerCircles workers={data.workers} onPick={pick} />
                </>
              )}
            </section>
          </div>
        )}

        {confirmClose && (
          <Dialog open onOpenChange={(open) => !open && setConfirmClose(false)}>
            <DialogContent
              showCloseButton={false}
              className="rounded-3xl border border-[var(--wb-border)] bg-[var(--wb-surface)] text-base text-[var(--wb-fg)]"
            >
              <DialogTitle className="text-2xl font-semibold">Zatvoriti unos?</DialogTitle>
              <DialogDescription className="text-lg text-[var(--wb-fg)]">
                Pranje je možda već zapisano. Proverite kolonu U toku.
              </DialogDescription>
              <div className="flex gap-4">
                <button
                  type="button"
                  onClick={() => setConfirmClose(false)}
                  className="min-h-16 flex-1 rounded-xl bg-[var(--wb-accent)] text-lg font-semibold text-[var(--wb-on-accent)]"
                >
                  Nazad na unos
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-16 flex-1 rounded-xl border border-[var(--wb-border-strong)] text-lg font-semibold"
                >
                  Zatvori
                </button>
              </div>
            </DialogContent>
          </Dialog>
        )}
      </DialogContent>
    </Dialog>
  );
}
