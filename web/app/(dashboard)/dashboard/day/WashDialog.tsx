"use client";

import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api";
import { correctWashAsOwner, voidWash } from "@/lib/dashboard-api";
import type { PaymentMethod, Wash } from "@/lib/terminal-api";
import { formatRsd, PAYMENT } from "@/app/terminal/[slug]/money";
import { dangerButton, focusRing, primaryButton, secondaryButton } from "../workers/styles";
import { amountText, parseAmount } from "./amounts";
import type { WashAction } from "./WashList";

const inputClass = `min-h-11 w-full rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 text-base text-[var(--wb-fg)] ${focusRing}`;

interface Props {
  action: WashAction;
  wash: Wash;
  onClose: () => void;
  onSaved: (message: string) => void;
  // The wash was changed or removed elsewhere: the page behind is out of date.
  onStale: () => void;
}

export function WashDialog({ action, wash, onClose, onSaved, onStale }: Props) {
  const [price, setPrice] = useState(amountText(wash.priceRsd ?? wash.listPriceRsd));
  const [payment, setPayment] = useState<PaymentMethod>(wash.paymentMethod ?? 0);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const isVoid = action === "void";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const amount = parseAmount(price);
    const text = reason.trim();
    const invalid = isVoid
      ? !text
        ? "Upišite razlog storniranja."
        : null
      : amount === null
        ? "Unesite ispravnu cenu."
        : amount === wash.priceRsd && payment === wash.paymentMethod
          ? "Cena i način plaćanja nisu promenjeni."
          : !text
            ? "Upišite razlog ispravke."
            : null;
    setError(invalid);
    if (invalid) return;

    inFlight.current = true;
    setSaving(true);
    try {
      if (isVoid) await voidWash(wash.id, text);
      else await correctWashAsOwner(wash.id, { paymentMethod: payment, priceRsd: amount!, reason: text });
      onSaved(isVoid ? `Pranje ${wash.plateNumber} je stornirano.` : `Pranje ${wash.plateNumber} je ispravljeno.`);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(
        status === 404
          ? "Pranje više ne postoji."
          : status === 400 || status === 403 || status === 409
            ? (err as ApiError).message
            : "Čuvanje nije uspelo. Pokušajte ponovo.",
      );
      if (status === 404 || status === 409) onStale();
      setSaving(false);
      inFlight.current = false;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !inFlight.current && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl bg-[var(--wb-bg)] text-[var(--wb-fg)]"
      >
        <DialogHeader>
          <DialogTitle className="text-lg leading-snug break-words">
            {isVoid ? "Storniraj pranje" : "Ispravi naplatu"}: {wash.plateNumber}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <p className="text-sm break-words">
            {wash.service.name}
            {wash.priceRsd !== null && ` · ${formatRsd(wash.priceRsd)}`}
            {wash.paymentMethod !== null && ` · ${PAYMENT[wash.paymentMethod]}`}
          </p>
          {isVoid ? (
            <p className="text-sm">
              Pranje se izbacuje iz svih zbirova, ali ostaje vidljivo u pregledu. <strong>Ovo ne može da se poništi.</strong>
            </p>
          ) : (
            <>
              <div className="space-y-1">
                <label htmlFor="wash-price" className="text-sm font-medium">
                  Cena (RSD)
                </label>
                <input
                  id="wash-price"
                  inputMode="decimal"
                  autoComplete="off"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className={`${inputClass} font-mono`}
                />
              </div>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">Način plaćanja</legend>
                <div className="flex gap-4">
                  {PAYMENT.map((label, value) => (
                    <label key={label} className="flex min-h-11 items-center gap-2">
                      <input
                        type="radio"
                        name="wash-payment"
                        className={`size-5 accent-[var(--wb-accent)] ${focusRing}`}
                        checked={payment === value}
                        onChange={() => setPayment(value as PaymentMethod)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}
          <div className="space-y-1">
            <label htmlFor="wash-reason" className="text-sm font-medium">
              Razlog
            </label>
            <textarea
              id="wash-reason"
              rows={2}
              maxLength={200}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className={`${inputClass} py-2`}
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-[var(--wb-danger)]">
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className={secondaryButton} disabled={saving} onClick={onClose}>
              Otkaži
            </button>
            <button type="submit" className={isVoid ? dangerButton : primaryButton} disabled={saving}>
              {saving ? "Čuvanje…" : isVoid ? "Storniraj pranje" : "Sačuvaj"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
