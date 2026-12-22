"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  completeWash,
  correctWash,
  type PaymentMethod,
  type TerminalWorker,
  type Wash,
} from "@/lib/terminal-api";
import { belgradeDateString, belgradeNoon, formatDateSr, formatTimeSr } from "@/lib/date-format";
import { formatPriceText, formatRsd, PAYMENT } from "./money";
import { findPending, removePending, savePending, type PendingItem } from "./pending";
import PriceKeypad from "./PriceKeypad";
import { useEntryData } from "./useEntryData";
import { usePinSubmit } from "./usePinSubmit";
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
  onClose: () => void;
  onSent: (wash: Wash, confirmedBy: TerminalWorker) => void;
}

const eyebrow = "mb-2 block font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-muted)]";
const toText = (amount: number) => String(amount).replace(".", ",");

export default function ChargePanel({ slug, today, kind, washId, wash, current, resumed, onClose, onSent }: Props) {
  const { data, failed, reload } = useEntryData(slug);
  const correcting = kind === "correct";
  // Fixed when the panel opens: polling must not change what the worker sees.
  const [shown] = useState(() => ({
    plate: wash?.plateNumber ?? resumed?.plate ?? "",
    serviceId: resumed?.serviceId ?? "",
    serviceName: wash?.service.name ?? resumed?.serviceName ?? "",
    bayId: wash?.bay.id ?? resumed?.bayId ?? "",
    bayName: wash?.bay.name ?? resumed?.bayName ?? "",
    reservationId: wash?.reservationId ?? resumed?.reservationId ?? null,
    listPriceRsd: wash?.listPriceRsd ?? resumed?.listPriceRsd ?? 0,
    startedAt: wash?.startedAt ?? resumed?.startedAt ?? null,
    startedBy: wash?.startedBy.name ?? null,
    oldPriceRsd: wash?.priceRsd ?? resumed?.oldPriceRsd ?? null,
    oldPaymentMethod: wash?.paymentMethod ?? resumed?.oldPaymentMethod ?? null,
  }));
  // Nothing is preselected for a finish; a correction starts from what was charged.
  const [method, setMethod] = useState<PaymentMethod | null>(
    () => resumed?.paymentMethod ?? (correcting ? shown.oldPaymentMethod : null),
  );
  const [price, setPrice] = useState(
    () => resumed?.price ?? toText((correcting ? shown.oldPriceRsd : null) ?? shown.listPriceRsd),
  );
  const [reason, setReason] = useState(resumed?.reason ?? "");
  const [keypad, setKeypad] = useState(false);

  const amount = price === "" ? null : Number(price.replace(",", "."));
  const lower = amount !== null && amount < shown.listPriceRsd;
  const needsReason = correcting || lower;
  const changed = method !== shown.oldPaymentMethod || amount !== shown.oldPriceRsd;
  const requestKey = JSON.stringify([method, amount, needsReason ? reason.trim() : null]);

  // Someone else changed it since this panel was opened. Sending would overwrite
  // that, unless the server already has exactly what is entered here.
  const stale =
    correcting &&
    current !== null &&
    (current.status !== 1 ||
      current.priceRsd !== shown.oldPriceRsd ||
      current.paymentMethod !== shown.oldPaymentMethod) &&
    !(current.status === 1 && current.priceRsd === amount && current.paymentMethod === method);

  function missing(): string | null {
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
    listPriceRsd: shown.listPriceRsd,
    startedAt: shown.startedAt,
    oldPriceRsd: shown.oldPriceRsd,
    oldPaymentMethod: shown.oldPaymentMethod,
    savedAt: new Date().toISOString(),
    // A voided wash is listed on the day it started.
    days: shown.startedAt ? [today, belgradeDateString(new Date(shown.startedAt))] : [today],
  });

  // Once saved, later changes are saved too.
  useEffect(() => {
    if (findPending(slug, `${kind}:${washId}`)) savePending(slug, item());
  }, [method, price, reason]); // eslint-disable-line react-hooks/exhaustive-deps

  const flow = usePinSubmit({
    requestKey,
    missing,
    reload,
    reopened: resumed !== null,
    send: (token) => {
      const charge = { paymentMethod: method!, priceRsd: amount! };
      return correcting
        ? correctWash(washId, { ...charge, reason: reason.trim() }, token)
        : completeWash(washId, { ...charge, priceReason: lower ? reason.trim() : null }, token);
    },
    onAttempt: () => savePending(slug, item()),
    onSent: (sent, confirmedBy) => {
      removePending(slug, `${kind}:${washId}`);
      onSent(sent, confirmedBy);
    },
  });
  const { busy } = flow;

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
              <p className="font-mono text-4xl font-semibold break-all">{shown.plate}</p>
              <p className="text-lg break-words">
                {shown.serviceName} · {shown.bayName}
              </p>
              <p className="text-[var(--wb-muted)]">
                {since && `Početak: ${shown.startedBy ? `${shown.startedBy}, ` : ""}${since}`}
              </p>
            </div>

            <div role="group" aria-label="Način plaćanja" className="grid grid-cols-2 gap-3">
              {PAYMENT.map((label, value) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={method === value}
                  onClick={() => {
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
                setKeypad(true);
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
              <p className="text-lg text-[var(--wb-warning)]">Niža od cenovnika ({formatRsd(shown.listPriceRsd)}).</p>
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
            aria-label={keypad ? "Cena" : "Ko naplaćuje"}
            className="rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4"
          >
            {keypad ? (
              <PriceKeypad
                value={price}
                onChange={(next) => {
                  setPrice(next);
                  flow.edited();
                }}
                onDone={() => setKeypad(false)}
              />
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
