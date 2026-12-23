"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  startWash,
  type TerminalReservation,
  type TerminalWorker,
  type Wash,
} from "@/lib/terminal-api";
import { formatTimeSr } from "@/lib/date-format";
import { formatRsd } from "./money";
import { findPending, removePending, savePending, type PendingItem } from "./pending";
import { normalizePlate, plateError } from "./plate";
import { useEntryData } from "./useEntryData";
import { usePinSubmit } from "./usePinSubmit";
import { newWashId } from "./washId";
import WorkerStep from "./WorkerStep";

interface Props {
  slug: string;
  // Set when the wash starts from a reservation that is on the shown day.
  reservation: TerminalReservation | null;
  // An unsent start that is opened again, with the same id.
  resumed: PendingItem | null;
  today: string;
  // Reports the id of this entry, so it is not checked while being sent.
  onId: (washId: string) => void;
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

export default function WashEntry({ slug, reservation, resumed, today, onId, onClose, onStarted }: Props) {
  const { data, failed, reload } = useEntryData(slug);
  // One id per entry: every retry sends it again, so nothing is recorded twice.
  const [washId] = useState(() => resumed?.washId ?? newWashId());
  const [initialPlate] = useState(() => resumed?.plate ?? reservation?.plateNumber?.toUpperCase() ?? "");
  const [plate, setPlate] = useState(initialPlate);
  const [serviceChoice, setServiceId] = useState(resumed?.serviceId ?? reservation?.service.id ?? "");
  const [bayChoice, setBayId] = useState(resumed?.bayId ?? reservation?.bay.id ?? "");
  const [conflict, setConflict] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const reservationId = resumed ? resumed.reservationId : (reservation?.id ?? null);

  const services = data?.services ?? [];
  const bays = data?.bays ?? [];
  // A wash from a reservation has its service: the worker only sees it.
  const reserved = reservationId !== null;
  const serviceId = reserved || services.some((s) => s.id === serviceChoice) ? serviceChoice : "";
  const active = services.find((s) => s.id === serviceId);
  const serviceName = active?.name ?? (reserved ? (reservation?.service.name ?? resumed?.serviceName) : undefined);
  const servicePrice =
    active?.priceRsd ?? (reservation?.service.id === serviceId ? reservation.service.priceRsd : undefined);
  const bayId = bays.some((b) => b.id === bayChoice) ? bayChoice : bays.length === 1 ? bays[0].id : "";
  const requestKey = JSON.stringify([normalizePlate(plate), serviceId, bayId]);
  const liveError = plateError(plate, reservation !== null && plate !== "");

  function missing(): string | null {
    if (!plate.trim()) return "Unesite tablicu.";
    const invalid = plateError(plate, true);
    if (invalid) return invalid;
    if (!serviceId) return "Izaberite uslugu.";
    if (!bayId) return "Izaberite boks.";
    return null;
  }

  const item = (): PendingItem => ({
    kind: "start",
    washId,
    reservationId,
    plate: plate.trim(),
    serviceId: serviceId || serviceChoice,
    serviceName: serviceName ?? resumed?.serviceName ?? "",
    bayId: bayId || bayChoice,
    bayName: bays.find((b) => b.id === bayId)?.name ?? resumed?.bayName ?? "",
    paymentMethod: null,
    price: "",
    reason: "",
    listPriceRsd: null,
    startedAt: null,
    oldPriceRsd: null,
    oldPaymentMethod: null,
    savedAt: new Date().toISOString(),
    days: [today],
  });

  // Once saved, later changes are saved too.
  useEffect(() => {
    onId(washId);
    if (data && findPending(slug, `start:${washId}`)) savePending(slug, item());
  }, [requestKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const flow = usePinSubmit({
    requestKey,
    missing,
    reload,
    reopened: resumed !== null,
    send: (token) =>
      startWash({ id: washId, reservationId, bayId, serviceId, plateNumber: plate.trim() }, token),
    onAttempt: () => {
      setConflict(false);
      savePending(slug, item());
    },
    onSent: (wash, confirmedBy) => {
      removePending(slug, `start:${washId}`);
      onStarted(wash, confirmedBy);
    },
    onRefused: (status, unanswered) => setConflict(status === 409 && (unanswered || resumed !== null)),
  });
  const { busy } = flow;

  function edited() {
    flow.edited();
    setConflict(false);
  }

  // The entry stays under "Nije poslato", but the worker must know it may be saved.
  function requestClose() {
    if (flow.unanswered) setConfirmClose(true);
    else onClose();
  }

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
                  autoFocus={!initialPlate || liveError !== null}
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
                {reserved ? (
                  <p
                    data-testid="reserved-service"
                    className={`${panel} flex flex-wrap items-baseline justify-between gap-x-4`}
                  >
                    <span className="text-2xl font-semibold break-words">{serviceName}</span>
                    {servicePrice !== undefined && <span className="font-mono text-xl">{formatRsd(servicePrice)}</span>}
                  </p>
                ) : services.length === 0 ? (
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
              <WorkerStep flow={flow} workers={data.workers} title="Ko pere" prompt="Unesite PIN za početak pranja">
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
              </WorkerStep>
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
