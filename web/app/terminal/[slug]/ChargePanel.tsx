"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  completeWash,
  correctWash,
  type PaymentMethod,
  type TerminalReservation,
  type TerminalWorker,
  type Wash,
} from "@/lib/terminal-api";
import { belgradeDateString, belgradeNoon, formatDateSr, formatTimeSr } from "@/lib/date-format";
import ExtraLines from "./ExtraLines";
import { formatPriceText, formatRsd, PAYMENT } from "./money";
import { nextBookingWarning } from "./nextBooking";
import {
  extraKey,
  findPending,
  removePending,
  savePending,
  unsentExtras,
  type PendingExtra,
  type PendingItem,
} from "./pending";
import PriceKeypad from "./PriceKeypad";
import PriceList, { TAKEN } from "./PriceList";
import { useEntryData } from "./useEntryData";
import { usePinSubmit } from "./usePinSubmit";
import { newWashId } from "./washId";
import WorkerStep from "./WorkerStep";

export type ChargeKind = "finish" | "correct";

export interface ChargeTarget {
  kind: ChargeKind;
  washId: string;
  // From the shown day; missing when an unsent item is opened without it.
  wash: Wash | null;
  resumed: PendingItem | null;
}

interface Props extends ChargeTarget {
  slug: string;
  // The wash as the day list has it now; `wash` is as it was when opened.
  current: Wash | null;
  today: string;
  bookings: TerminalReservation[];
  // Loads the day again, after the server refused what was sent.
  onRefresh: () => void;
  onClose: () => void;
  // `missing`: added services that the answer does not have.
  onSent: (wash: Wash, confirmedBy: TerminalWorker, missing: string[]) => void;
}

const eyebrow = "mb-2 block font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-muted)]";
// The server's words; it may ask for a reason the local prices do not call for.
const REASON_REQUIRED = "Unesite razlog niže cene.";
const TAKEN_ELSEWHERE = `${TAKEN} Zatvorite i otvorite naplatu iz današnjeg prikaza.`;
const toText = (amount: number) => String(amount).replace(".", ",");
const sum = (base: number, extras: PendingExtra[]) =>
  Math.round(extras.reduce((total, x) => total + x.priceRsd, base) * 100) / 100;

export default function ChargePanel({ slug, today, kind, washId, wash, current, resumed, bookings, onRefresh, onClose, onSent }: Props) {
  const { data, failed, reload } = useEntryData(slug);
  const correcting = kind === "correct";
  // Fixed when the panel opens: polling must not change what the worker sees.
  const [shown] = useState(() => ({
    plate: wash?.plateNumber ?? resumed?.plate ?? "",
    serviceId: wash?.service.id ?? resumed?.serviceId ?? "",
    serviceName: wash?.service.name ?? resumed?.serviceName ?? "",
    bayId: wash?.bay.id ?? resumed?.bayId ?? "",
    bayName: wash?.bay.name ?? resumed?.bayName ?? "",
    reservationId: wash?.reservationId ?? resumed?.reservationId ?? null,
    listPriceRsd: wash?.listPriceRsd ?? resumed?.listPriceRsd ?? 0,
    startedAt: wash?.startedAt ?? resumed?.startedAt ?? null,
    startedBy: wash?.startedBy.name ?? null,
    oldPriceRsd: wash?.priceRsd ?? resumed?.oldPriceRsd ?? null,
    oldPaymentMethod: wash?.paymentMethod ?? resumed?.oldPaymentMethod ?? null,
    extras: wash?.extras ?? [],
  }));
  // Nothing is preselected for a finish; a correction starts from what was charged.
  const [method, setMethod] = useState<PaymentMethod | null>(
    () => resumed?.paymentMethod ?? (correcting ? shown.oldPaymentMethod : null),
  );
  // Services added here, or waiting to be sent: they go with the charge. A saved
  // charge keeps exactly its own choice.
  const [picked, setExtras] = useState<PendingExtra[]>(() => {
    if (correcting) return [];
    const chosen = resumed ? (resumed.extras ?? []) : unsentExtras(slug, washId);
    return chosen.filter((x) => !shown.extras.some((s) => s.id === x.id));
  });
  // Not on the server yet, so they cost what the price list says now.
  const extras = picked.map((x) => ({
    ...x,
    priceRsd: data?.services.find((s) => s.id === x.serviceId)?.priceRsd ?? x.priceRsd,
  }));
  // What the server has on the wash, as far as the total here counts it.
  const [server, setServer] = useState(() => ({ extras: shown.extras, listPriceRsd: shown.listPriceRsd }));
  // Picks taken out because the wash has that service already.
  const [dropped, setDropped] = useState<string[]>([]);
  const latest = !correcting && current?.status === 0 ? current : null;
  const onServer = latest ? (latest.extras ?? []) : server.extras;
  const clash = picked.filter(
    (x) => x.serviceId === shown.serviceId || onServer.some((s) => s.service.id === x.serviceId && s.id !== x.id),
  );
  if (clash.length > 0) {
    if (latest) setServer({ extras: onServer, listPriceRsd: latest.listPriceRsd });
    setExtras(picked.filter((x) => !clash.includes(x) && !onServer.some((s) => s.id === x.id)));
    setDropped((names) => [...names, ...clash.map((x) => x.name)]);
  }
  const listTotal = sum(server.listPriceRsd, extras);
  // The amount on screen. It is taken from the price list as soon as that is
  // there and then changes only by the worker's tap, never by a refresh.
  const [typed, setPrice] = useState<string | null>(() => {
    if (correcting) return resumed?.price ?? toText(shown.oldPriceRsd ?? shown.listPriceRsd);
    return resumed?.price ?? null;
  });
  if (typed === null && data && clash.length === 0) setPrice(toText(listTotal));
  const [source, setSource] = useState<"list" | "saved" | "hand">(!correcting && resumed ? "saved" : "list");
  const price = typed ?? toText(listTotal);
  const [listChanged, setListChanged] = useState(false);
  const [reasonAsked, setReasonAsked] = useState(false);
  // A pick was refused and the wash is not on the shown day, so it cannot be dropped.
  const [refusedTaken, setRefusedTaken] = useState(false);
  const blocked = refusedTaken && current === null;
  // Only what the worker changes is written to the saved item, not opening it.
  const touched = useRef(false);
  const [reason, setReason] = useState(resumed?.reason ?? "");
  // What takes the place of the worker circles.
  const [side, setSide] = useState<"keypad" | "list" | null>(null);
  const keypad = side === "keypad";

  const amount = price === "" ? null : Number(price.replace(",", "."));
  const lower = amount !== null && amount < listTotal;
  const needsReason = correcting || lower || reasonAsked;
  const changed = method !== shown.oldPaymentMethod || amount !== shown.oldPriceRsd;
  const requestKey = JSON.stringify([method, amount, needsReason ? reason.trim() : null, extras.map((x) => x.id)]);

  // Someone else changed it since this panel was opened. Sending would overwrite
  // that, unless the server already has exactly what is entered here. For a
  // finish: a service was added that the total here does not have.
  const stale =
    current !== null &&
    (correcting
      ? (current.status !== 1 ||
        current.priceRsd !== shown.oldPriceRsd ||
        current.paymentMethod !== shown.oldPaymentMethod) &&
        !(current.status === 1 && current.priceRsd === amount && current.paymentMethod === method)
      : current.status === 0 &&
        (current.extras ?? []).some((x) => ![...server.extras, ...picked].some((known) => known.id === x.id)));

  // Waiting to be sent but not part of this charge, e.g. added from the card later.
  const unsent = correcting
    ? []
    : unsentExtras(slug, washId).filter(
        (x) =>
          !picked.some((p) => p.id === x.id || p.serviceId === x.serviceId) &&
          x.serviceId !== shown.serviceId &&
          !onServer.some((s) => s.id === x.id || s.service.id === x.serviceId),
      );

  function missing(): string | null {
    if (blocked) return TAKEN_ELSEWHERE;
    if (stale) return "Pranje je u međuvremenu promenjeno.";
    if (method === null) return "Izaberite način plaćanja.";
    if (amount === null) return "Unesite cenu.";
    if (correcting && !changed) return "Ništa nije promenjeno.";
    if (needsReason && !reason.trim()) return correcting ? "Unesite razlog izmene." : "Unesite razlog niže cene.";
    return null;
  }

  const item = (): PendingItem => ({
    kind,
    washId,
    reservationId: shown.reservationId,
    plate: shown.plate,
    serviceId: shown.serviceId,
    serviceName: shown.serviceName,
    bayId: shown.bayId,
    bayName: shown.bayName,
    paymentMethod: method,
    price,
    reason,
    listPriceRsd: server.listPriceRsd,
    startedAt: shown.startedAt,
    oldPriceRsd: shown.oldPriceRsd,
    oldPaymentMethod: shown.oldPaymentMethod,
    savedAt: new Date().toISOString(),
    // A voided wash is listed on the day it started.
    days: shown.startedAt ? [today, belgradeDateString(new Date(shown.startedAt))] : [today],
    ...(extras.length > 0 && { extras }),
  });

  // Once saved, later changes are saved too.
  useEffect(() => {
    if (touched.current && findPending(slug, `${kind}:${washId}`)) savePending(slug, item());
  }, [method, typed, reason, picked]); // eslint-disable-line react-hooks/exhaustive-deps

  const flow = usePinSubmit({
    requestKey,
    missing,
    reload,
    reopened: resumed !== null,
    send: (token) => {
      const charge = { paymentMethod: method!, priceRsd: amount! };
      return correcting
        ? correctWash(washId, { ...charge, reason: reason.trim() }, token)
        : completeWash(
            washId,
            {
              ...charge,
              priceReason: needsReason ? reason.trim() : null,
              ...(extras.length > 0 && { extras: extras.map(({ id, serviceId }) => ({ id, serviceId })) }),
            },
            token,
          );
    },
    onAttempt: () => savePending(slug, item()),
    onRefused: (status, _unanswered, message) => {
      if (correcting) return;
      if (status === 400 && message === REASON_REQUIRED) setReasonAsked(true);
      if (status === 409 && message === TAKEN) setRefusedTaken(true);
      // The prices or the wash are not what this tablet has.
      if (status === 400 || status === 409) {
        reload();
        onRefresh();
      }
    },
    onSent: (sent, confirmedBy) => {
      removePending(slug, `${kind}:${washId}`);
      const recorded = new Set(sent.extras?.map((x) => x.id));
      for (const x of extras) if (recorded.has(x.id)) removePending(slug, extraKey(washId, x.id));
      onSent(sent, confirmedBy, extras.filter((x) => !recorded.has(x.id)).map((x) => x.name));
    },
  });
  const { busy } = flow;

  // The total changed under the worker: back to the circles, so it is seen first.
  useEffect(() => {
    if (dropped.length > 0) flow.toCircles();
  }, [dropped]); // eslint-disable-line react-hooks/exhaustive-deps

  // The worker's own change of the price or the services.
  function changePrice(next: string | null, from: "list" | "hand") {
    touched.current = true;
    setPrice(next);
    setSource(from);
    setReasonAsked(false);
  }

  function changeExtras(next: PendingExtra[]) {
    touched.current = true;
    setReasonAsked(false);
    // The amount goes with the services only if it is the list total now.
    if (source !== "hand" && amount === listTotal) changePrice(null, "list");
    setExtras(next);
    setListChanged(true);
    flow.edited();
  }

  const warning =
    data && extras.length > 0
      ? nextBookingWarning(
          shown,
          [shown.serviceId, ...server.extras.map((x) => x.service.id), ...extras.map((x) => x.serviceId)],
          data.services,
          bookings,
        )
      : null;

  const startedOn = shown.startedAt && belgradeDateString(new Date(shown.startedAt));
  const since =
    shown.startedAt &&
    formatTimeSr(shown.startedAt) +
      (startedOn !== today
        ? `, ${formatDateSr(belgradeNoon(startedOn!), { timeZone: "Europe/Belgrade" })}`
        : "");
  const values = (p: number | null, m: PaymentMethod | null) =>
    `${p === null ? "—" : formatRsd(p)} · ${m === null ? "—" : PAYMENT[m]}`;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        // Focusing the reason field would open the keyboard.
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-y-auto rounded-none bg-[var(--wb-bg)] p-0 text-base text-[var(--wb-fg)] ring-0 sm:max-w-none"
      >
        <header className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--wb-border)] bg-[var(--wb-surface)] px-6 py-3">
          <DialogTitle className="text-2xl font-bold">{correcting ? "Ispravka naplate" : "Naplata pranja"}</DialogTitle>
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
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-4xl font-semibold break-all">{shown.plate}</p>
                  <p className="text-lg break-words">
                    {shown.serviceName} · {shown.bayName}
                  </p>
                  <p className="text-[var(--wb-muted)]">
                    {since && `Početak: ${shown.startedBy ? `${shown.startedBy}, ` : ""}${since}`}
                  </p>
                </div>
                {!correcting && (
                  <button
                    type="button"
                    aria-expanded={side === "list"}
                    onClick={() => {
                      flow.toCircles();
                      setSide("list");
                    }}
                    className="min-h-16 rounded-xl border-2 border-[var(--wb-border-strong)] px-5 text-lg font-semibold"
                  >
                    + Dodaj uslugu
                  </button>
                )}
              </div>
              <ExtraLines extras={server.extras} />
              {extras.length > 0 && (
                <ul aria-label="Dodate usluge" className="mt-2 space-y-2">
                  {extras.map((x) => (
                    <li key={x.id} className="flex items-center gap-3">
                      <span className="min-w-0 flex-1 text-lg font-semibold break-words">
                        + {x.name} <span className="font-mono whitespace-nowrap">{formatRsd(x.priceRsd)}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => changeExtras(extras.filter((other) => other.id !== x.id))}
                        aria-label={`Ukloni uslugu: ${x.name}`}
                        className="flex size-16 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)]"
                      >
                        <X className="size-7" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {warning && <p className="mt-2 text-[var(--wb-warning)]">{warning}</p>}
            </div>

            {dropped.length > 0 && (
              <p className="rounded-xl border-2 border-[var(--wb-warning)] bg-[var(--wb-surface)] px-4 py-2 text-lg font-semibold">
                Već na pranju, uklonjeno iz izbora: {dropped.join(", ")}. Po cenovniku sada: {formatRsd(listTotal)}.
              </p>
            )}
            {unsent.length > 0 && (
              <p className="rounded-xl border-2 border-[var(--wb-warning)] bg-[var(--wb-surface)] px-4 py-2 text-lg font-semibold">
                Nije poslato i nije u ovoj naplati: {unsent.map((x) => x.name).join(", ")}
              </p>
            )}

            <div role="group" aria-label="Način plaćanja" className="grid grid-cols-2 gap-3">
              {PAYMENT.map((label, value) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={method === value}
                  onClick={() => {
                    touched.current = true;
                    setMethod(value as PaymentMethod);
                    flow.edited();
                  }}
                  className={`min-h-20 rounded-xl border-2 text-2xl font-semibold ${
                    method === value
                      ? "border-[var(--wb-accent)] bg-[var(--wb-accent)] text-[var(--wb-on-accent)]"
                      : "border-[var(--wb-border-strong)] bg-[var(--wb-surface)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-expanded={keypad}
              onClick={() => {
                flow.toCircles();
                setSide("keypad");
              }}
              className="flex min-h-20 w-full flex-wrap items-center justify-between gap-x-4 rounded-xl border-2 border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-4 text-left"
            >
              <span>
                <span className="block font-mono text-sm uppercase tracking-widest text-[var(--wb-muted)]">Cena</span>
                <span className="font-mono text-3xl font-semibold">{formatPriceText(price)} RSD</span>
              </span>
              <span className="text-lg font-semibold text-[var(--wb-accent-text)]">Promeni cenu</span>
            </button>
            {lower && (
              <p className="text-lg text-[var(--wb-warning)]">Niža od cenovnika ({formatRsd(listTotal)}).</p>
            )}
            {/* A typed price is never replaced on its own. */}
            {!correcting && amount !== listTotal && (source !== "hand" || listChanged || extras.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-[var(--wb-warning)] bg-[var(--wb-surface)] px-4 py-2">
                <p className="text-lg font-semibold">
                  {source === "hand" || amount === null
                    ? "Cena je uneta ručno."
                    : source === "saved"
                      ? `Sačuvana cena: ${formatRsd(amount)}.`
                      : `Cenovnik je promenjen, cena je ostala ${formatRsd(amount)}.`}{" "}
                  Po cenovniku sada: {formatRsd(listTotal)}.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    changePrice(toText(listTotal), "list");
                    flow.edited();
                  }}
                  className="min-h-16 rounded-xl border-2 border-[var(--wb-border-strong)] px-5 text-lg font-semibold"
                >
                  Uzmi {formatRsd(listTotal)}
                </button>
              </div>
            )}

            {needsReason && (
              <div>
                <label htmlFor="charge-reason" className={eyebrow}>
                  {correcting ? "Razlog ispravke" : "Razlog niže cene"}
                </label>
                <input
                  id="charge-reason"
                  value={reason}
                  onChange={(e) => {
                    touched.current = true;
                    setReason(e.target.value);
                    flow.edited();
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  maxLength={200}
                  autoComplete="off"
                  enterKeyHint="done"
                  className="h-16 w-full rounded-xl border-2 border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-4 text-xl"
                />
              </div>
            )}

            {correcting ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface-muted)] px-4 py-3 text-lg">
                <dt className="text-[var(--wb-muted)]">Staro</dt>
                <dd data-testid="old-values">
                  {!stale
                    ? values(shown.oldPriceRsd, shown.oldPaymentMethod)
                    : current.status === 2
                      ? "Stornirano"
                      : values(current.priceRsd, current.paymentMethod)}
                </dd>
                <dt className="font-semibold">Novo</dt>
                <dd data-testid="new-values" className="font-semibold">
                  {values(amount, method)}
                </dd>
              </dl>
            ) : (
              <p className="text-[var(--wb-muted)]">Pogrešno pokrenuto pranje stornira vlasnik.</p>
            )}
          </fieldset>

          <section
            aria-label={keypad ? "Cena" : side === "list" ? "Dodavanje usluge" : "Ko naplaćuje"}
            className="rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4"
          >
            {keypad ? (
              <PriceKeypad
                value={price}
                onChange={(next) => {
                  changePrice(next, "hand");
                  flow.edited();
                }}
                onDone={() => setSide(null)}
              />
            ) : blocked ? (
              <p role="alert" className="text-xl font-semibold text-[var(--wb-warning)]">
                {TAKEN_ELSEWHERE}
              </p>
            ) : stale ? (
              <div role="alert" className="space-y-2 text-[var(--wb-warning)]">
                <p className="text-xl font-semibold">Pranje je u međuvremenu promenjeno.</p>
                <p className="text-lg">
                  {flow.unanswered
                    ? "Prethodno slanje je možda zapisano. Proverite karticu."
                    : resumed
                      ? "Zatvorite, proverite karticu pa otvorite ponovo."
                      : "Ništa nije poslato. Zatvorite, proverite karticu pa otvorite ponovo."}
                </p>
              </div>
            ) : failed ? (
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
            ) : !data ? (
              <p className="text-center text-xl text-[var(--wb-muted)]">Učitavanje...</p>
            ) : side === "list" ? (
              <div className="space-y-3">
                <PriceList
                  services={data.services}
                  note={(id) =>
                    id === shown.serviceId
                      ? "Već na pranju"
                      : extras.some((x) => x.serviceId === id) || onServer.some((x) => x.service.id === id)
                        ? "Već dodato"
                        : unsent.some((x) => x.serviceId === id)
                          ? "Nije poslato"
                          : null
                  }
                  disabled={(id) =>
                    id === shown.serviceId ||
                    extras.some((x) => x.serviceId === id) ||
                    onServer.some((x) => x.service.id === id)
                  }
                  onPick={(s) => {
                    const known = unsentExtras(slug, washId).find(
                      (x) => x.serviceId === s.id && !server.extras.some((added) => added.id === x.id),
                    );
                    changeExtras([
                      ...extras,
                      known ?? { id: newWashId(), serviceId: s.id, name: s.name, priceRsd: s.priceRsd },
                    ]);
                    setSide(null);
                  }}
                />
                <button
                  type="button"
                  onClick={() => setSide(null)}
                  className="min-h-16 w-full rounded-xl border border-[var(--wb-border-strong)] text-lg font-semibold"
                >
                  Nazad
                </button>
              </div>
            ) : (
              <div className="mx-auto max-w-md">
                <WorkerStep
                  flow={flow}
                  workers={data.workers}
                  title={correcting ? "Ko ispravlja" : "Ko naplaćuje"}
                  prompt={correcting ? "Unesite PIN za ispravku" : "Unesite PIN za naplatu"}
                />
              </div>
            )}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
