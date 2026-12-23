"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  addExtra,
  type ServiceOption,
  type TerminalReservation,
  type TerminalWorker,
  type Wash,
} from "@/lib/terminal-api";
import { belgradeDateString } from "@/lib/date-format";
import ExtraLines from "./ExtraLines";
import { formatRsd } from "./money";
import { nextBookingWarning } from "./nextBooking";
import { extraKey, removePending, savePending, unsentExtras, type PendingExtra, type PendingItem } from "./pending";
import PriceList, { TAKEN } from "./PriceList";
import { useEntryData } from "./useEntryData";
import { usePinSubmit } from "./usePinSubmit";
import { newWashId } from "./washId";
import WorkerStep from "./WorkerStep";

export interface AddTarget {
  washId: string;
  // From the shown day; missing when an unsent item is opened without it.
  wash: Wash | null;
  resumed: PendingItem | null;
}

interface Props extends AddTarget {
  slug: string;
  // The wash as the day list has it now.
  current: Wash | null;
  today: string;
  bookings: TerminalReservation[];
  // Reports the item being entered, so it is not checked while being sent.
  onKey: (key: string) => void;
  // Loads the day again, after the server refused what was sent.
  onRefresh: () => void;
  onClose: () => void;
  onSent: (wash: Wash, extra: PendingExtra, confirmedBy: TerminalWorker) => void;
}

const TAKEN_ELSEWHERE = `${TAKEN} Zatvorite i otvorite pranje iz današnjeg prikaza.`;

export default function AddExtraPanel(props: Props) {
  const { slug, washId, wash, resumed, current, today, bookings, onKey, onRefresh, onClose, onSent } = props;
  const { data, failed, reload } = useEntryData(slug);
  const [shown] = useState(() => ({
    plate: wash?.plateNumber ?? resumed?.plate ?? "",
    serviceId: wash?.service.id ?? resumed?.serviceId ?? "",
    serviceName: wash?.service.name ?? resumed?.serviceName ?? "",
    bayId: wash?.bay.id ?? resumed?.bayId ?? "",
    bayName: wash?.bay.name ?? resumed?.bayName ?? "",
    reservationId: wash?.reservationId ?? resumed?.reservationId ?? null,
    listPriceRsd: wash?.listPriceRsd ?? resumed?.listPriceRsd ?? 0,
    startedAt: wash?.startedAt ?? resumed?.startedAt ?? null,
  }));
  const [choice, setChoice] = useState<PendingExtra | null>(resumed?.extras?.[0] ?? null);

  // Refused for a wash that is not on the shown day, so nothing here can tell why.
  const [refusedTaken, setRefusedTaken] = useState<string | null>(null);
  const blocked = choice !== null && refusedTaken === choice.id && current === null;
  const latest = current ?? wash;
  const added = latest?.extras ?? [];
  const total = latest?.listPriceRsd ?? shown.listPriceRsd;
  const saved = choice !== null && added.some((x) => x.id === choice.id);
  const onWash = (serviceId: string) => serviceId === shown.serviceId || added.some((x) => x.service.id === serviceId);
  // Added meanwhile, e.g. on another tablet: it cannot be on the wash twice.
  const taken = choice !== null && !saved && onWash(choice.serviceId);
  // Not on the server yet, so it costs what the price list says now.
  const priced = choice && {
    ...choice,
    priceRsd: data?.services.find((s) => s.id === choice.serviceId)?.priceRsd ?? choice.priceRsd,
  };
  const ended = current !== null && current.status !== 0;
  const unsent = unsentExtras(slug, washId).filter((x) => !added.some((a) => a.id === x.id));
  const warning =
    data &&
    nextBookingWarning(
      shown,
      [shown.serviceId, ...added.map((x) => x.service.id), ...(choice && !saved && !taken ? [choice.serviceId] : [])],
      data.services,
      bookings,
    );

  useEffect(() => {
    if (choice) onKey(extraKey(washId, choice.id));
  }, [choice]); // eslint-disable-line react-hooks/exhaustive-deps

  const item = (extra: PendingExtra): PendingItem => ({
    kind: "extra",
    washId,
    reservationId: shown.reservationId,
    plate: shown.plate,
    serviceId: shown.serviceId,
    serviceName: shown.serviceName,
    bayId: shown.bayId,
    bayName: shown.bayName,
    paymentMethod: null,
    price: "",
    reason: "",
    listPriceRsd: shown.listPriceRsd,
    startedAt: shown.startedAt,
    oldPriceRsd: null,
    oldPaymentMethod: null,
    savedAt: new Date().toISOString(),
    days: shown.startedAt ? [today, belgradeDateString(new Date(shown.startedAt))] : [today],
    extras: [extra],
  });

  const flow = usePinSubmit({
    requestKey: choice?.id ?? "",
    missing: () => {
      if (!choice) return "Izaberite uslugu.";
      if (blocked) return TAKEN_ELSEWHERE;
      if (taken) return TAKEN;
      return ended && !saved ? "Pranje više nije u toku." : null;
    },
    reload,
    reopened: resumed !== null,
    send: (token) => addExtra(washId, { id: choice!.id, serviceId: choice!.serviceId }, token),
    onAttempt: () => savePending(slug, item(priced!)),
    onRefused: (status, _unanswered, message) => {
      if (status !== 409) return;
      if (message === TAKEN) setRefusedTaken(choice!.id);
      reload();
      onRefresh();
    },
    onSent: (sent, confirmedBy) => {
      removePending(slug, extraKey(washId, choice!.id));
      onSent(sent, priced!, confirmedBy);
    },
  });
  const { busy } = flow;

  // The same id for a service that is waiting to be sent, so it is added once.
  function pick(service: ServiceOption) {
    const known = unsent.find((x) => x.serviceId === service.id);
    const next =
      known ??
      (choice?.serviceId === service.id && !saved
        ? choice
        : { id: newWashId(), serviceId: service.id, name: service.name, priceRsd: service.priceRsd });
    if (next.id === choice?.id) return;
    setChoice(next);
    flow.edited();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-y-auto rounded-none bg-[var(--wb-bg)] p-0 text-base text-[var(--wb-fg)] ring-0 sm:max-w-none"
      >
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--wb-border)] bg-[var(--wb-surface)] px-6 py-3">
          <DialogTitle className="text-2xl font-bold">Dodavanje usluge</DialogTitle>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Zatvori"
            className="flex size-16 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)] disabled:opacity-40"
          >
            <X className="size-8" />
          </button>
        </header>

        <div className="grid grid-cols-1 items-start gap-4 p-4 min-[1000px]:grid-cols-[minmax(0,1fr)_420px]">
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <div className="rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] px-4 py-3">
              <p className="font-mono text-3xl font-semibold break-all">{shown.plate}</p>
              <p className="text-lg break-words">
                {shown.serviceName} · {shown.bayName}
              </p>
              <ExtraLines extras={added} />
              <p className="text-lg font-semibold">
                {priced && !saved && !taken
                  ? `Ukupno sa izabranom uslugom: ${formatRsd(total + priced.priceRsd)}`
                  : `Ukupno: ${formatRsd(total)}`}
              </p>
            </div>

            {warning && <p className="text-lg font-semibold text-[var(--wb-warning)]">{warning}</p>}

            {data && (
              <PriceList
                services={data.services}
                selectedId={choice?.serviceId ?? ""}
                note={(id) =>
                  id === shown.serviceId
                    ? "Već na pranju"
                    : added.some((x) => x.service.id === id)
                      ? "Već dodato"
                      : unsent.some((x) => x.serviceId === id)
                        ? "Nije poslato"
                        : null
                }
                disabled={onWash}
                onPick={pick}
              />
            )}
          </fieldset>

          <section
            aria-label="Ko dodaje"
            className="rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4"
          >
            {failed ? (
              <div role="alert" className="space-y-3">
                <p className="text-lg text-[var(--wb-danger)]">Greška pri učitavanju podataka.</p>
                <button
                  type="button"
                  onClick={reload}
                  className="min-h-16 w-full rounded-xl bg-[var(--wb-accent)] text-lg font-semibold text-[var(--wb-on-accent)]"
                >
                  Pokušaj ponovo
                </button>
              </div>
            ) : blocked ? (
              <p role="alert" className="text-xl font-semibold text-[var(--wb-warning)]">
                {TAKEN_ELSEWHERE}
              </p>
            ) : !data ? (
              <p className="text-center text-xl text-[var(--wb-muted)]">Učitavanje...</p>
            ) : (
              <div className="mx-auto max-w-md">
                <WorkerStep flow={flow} workers={data.workers} title="Ko dodaje" prompt="Unesite PIN za dodavanje usluge">
                  {flow.unanswered && !flow.canRetry && (
                    <p className="mb-3 text-lg">Prethodno slanje je možda zapisano. Proverite karticu.</p>
                  )}
                </WorkerStep>
              </div>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
