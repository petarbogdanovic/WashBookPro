"use client";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatDateSr, formatTimeSr } from "@/lib/date-format";
import type { TerminalReservation } from "@/lib/terminal-api";

interface Props {
  reservation: TerminalReservation;
  title: string;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}

export default function CancelDialog({ reservation: r, title, confirmLabel, onConfirm, onClose }: Props) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="rounded-3xl border border-[var(--wb-border)] bg-[var(--wb-surface)] text-base text-[var(--wb-fg)]"
      >
        <DialogTitle className="text-2xl font-semibold">{title}</DialogTitle>
        <DialogDescription className="text-lg text-[var(--wb-fg)]">
          {formatDateSr(new Date(r.startsAt), { weekday: true, timeZone: "Europe/Belgrade" })} u{" "}
          {formatTimeSr(r.startsAt)} · {r.customer.name} · {r.service.name}
        </DialogDescription>
        <div className="flex gap-4">
          <button
            onClick={onClose}
            className="min-h-16 flex-1 rounded-xl border border-[var(--wb-border-strong)] text-lg font-semibold"
          >
            Ne, zadrži
          </button>
          <button
            onClick={onConfirm}
            className="min-h-16 flex-1 rounded-xl bg-[var(--wb-danger)] text-lg font-semibold text-[var(--wb-on-danger)]"
          >
            {confirmLabel}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
