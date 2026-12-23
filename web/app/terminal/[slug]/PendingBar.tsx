"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PENDING_LABEL, pendingKey, type PendingItem, type PendingKind } from "./pending";
import type { Conflict } from "./usePending";

const LOSS: Record<PendingKind, string> = {
  start: "Uneti podaci se brišu. Ako server nije primio pranje, ono nije upisano i mora se uneti ponovo.",
  finish: "Uneti podaci se brišu. Ako server nije primio naplatu, ona nije zapisana. Proverite karticu pranja.",
  correct: "Uneti podaci se brišu. Ako server nije primio ispravku, ostaju stari iznos i način plaćanja.",
  extra: "Uneti podaci se brišu. Ako server nije primio uslugu, ona nije upisana. Proverite karticu pranja.",
};

// Services are told apart by name: a wash can have several unsent ones.
const label = (item: PendingItem) =>
  item.kind === "extra" ? `${PENDING_LABEL.extra}: ${item.extras![0].name}` : PENDING_LABEL[item.kind];

interface Props {
  items: PendingItem[];
  // Keyed like the items: the server has something else than was entered.
  conflicts: Record<string, Conflict>;
  onOpen: (item: PendingItem) => void;
  onRemove: (item: PendingItem) => void;
}

export default function PendingBar({ items, conflicts, onOpen, onRemove }: Props) {
  const [toRemove, setToRemove] = useState<PendingItem | null>(null);
  // A day refresh may resolve or replace the item while the dialog is open. It
  // must not come back later, over a new entry.
  if (toRemove && !items.some((i) => pendingKey(i) === pendingKey(toRemove) && i.savedAt === toRemove.savedAt)) {
    setToRemove(null);
  }
  if (items.length === 0) return null;

  const refused = items.filter((item) => conflicts[pendingKey(item)]);
  const unsent = items.filter((item) => !conflicts[pendingKey(item)]);
  const warned = toRemove !== null && conflicts[pendingKey(toRemove)] !== undefined;
  const checkTitle = refused.every((item) => item.kind === "start") ? "Proverite pranje" : "Proverite naplatu";

  return (
    <>
      {refused.length > 0 && (
        <section
          aria-label={checkTitle}
          className="rounded-2xl border-4 border-[var(--wb-danger)] bg-[var(--wb-surface)] p-3"
        >
          <h2 className="mb-2 font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-danger)]">
            {checkTitle}
          </h2>
          <ul className="space-y-6">
            {refused.map((item) => {
              const conflict = conflicts[pendingKey(item)];
              return (
                <li key={pendingKey(item)} className="space-y-3 text-lg">
                  <p className="text-xl font-semibold">
                    <span className="font-mono text-2xl">{item.plate}</span> · {label(item)}: važi ono što je
                    već upisano, vaš unos nije primenjen.
                  </p>
                  <dl className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border-2 border-[var(--wb-fg)] px-3 py-2">
                      <dt className="font-semibold">Važi</dt>
                      <dd className="text-2xl font-semibold break-words">{conflict.recorded}</dd>
                    </div>
                    <div className="px-3 py-2 text-[var(--wb-muted)]">
                      <dt>Vaš unos (ne važi)</dt>
                      <dd className="break-words">{conflict.entered}</dd>
                    </div>
                  </dl>
                  <p>{conflict.hint}</p>
                  <div className="flex justify-end pt-3">
                    <button
                      type="button"
                      onClick={() => setToRemove(item)}
                      className="min-h-16 rounded-xl border border-[var(--wb-border-strong)] px-5"
                    >
                      Provereno, zatvori
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {unsent.length > 0 && (
        <section
          aria-label="Nije poslato"
          className="rounded-2xl border-2 border-[var(--wb-warning)] bg-[var(--wb-surface)] p-3"
        >
          <h2 className="font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-warning)]">
            Nije poslato
          </h2>
          <p className="mb-2 text-lg">
            Dodirnite tablicu da proverite i pošaljete <span className="whitespace-nowrap">PIN-om</span>.
          </p>
          <ul className="flex flex-wrap gap-4">
            {unsent.map((item) => (
              <li key={pendingKey(item)} className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onOpen(item)}
                  className="flex min-h-16 items-center gap-3 rounded-xl border border-[var(--wb-border-strong)] px-4 text-lg"
                >
                  <span className="font-mono text-2xl font-semibold">{item.plate}</span>
                  <span>{label(item)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setToRemove(item)}
                  aria-label={`Ukloni neposlato: ${item.plate}, ${label(item)}`}
                  className="flex size-16 shrink-0 items-center justify-center rounded-xl border border-[var(--wb-border-strong)]"
                >
                  <X className="size-7" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {toRemove && (
        <Dialog open onOpenChange={(open) => !open && setToRemove(null)}>
          <DialogContent
            showCloseButton={false}
            className="rounded-3xl border border-[var(--wb-border)] bg-[var(--wb-surface)] text-base text-[var(--wb-fg)]"
          >
            <DialogTitle className="text-2xl font-semibold">
              {warned ? "Zatvoriti upozorenje?" : "Ukloniti neposlato?"}
            </DialogTitle>
            <DialogDescription className="text-lg text-[var(--wb-fg)]">
              {toRemove.plate}, {label(toRemove)}.{" "}
              {warned
                ? "Vaš unos se briše i više se neće videti šta ste uneli."
                : LOSS[toRemove.kind]}
            </DialogDescription>
            <div className="flex gap-4">
              <button
                type="button"
                onClick={() => setToRemove(null)}
                className="min-h-16 flex-1 rounded-xl bg-[var(--wb-accent)] text-lg font-semibold text-[var(--wb-on-accent)]"
              >
                Ne, zadrži
              </button>
              <button
                type="button"
                onClick={() => {
                  onRemove(toRemove);
                  setToRemove(null);
                }}
                className="min-h-16 flex-1 rounded-xl border-2 border-[var(--wb-danger)] text-lg font-semibold text-[var(--wb-danger)]"
              >
                {warned ? "Da, zatvori" : "Da, ukloni"}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
