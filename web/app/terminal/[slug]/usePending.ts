"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getWashes, type PaymentMethod, type Wash } from "@/lib/terminal-api";
import { formatRsd, PAYMENT } from "./money";
import { findPending, parsePending, pendingKey, readRaw, removePending, subscribePending, type PendingItem } from "./pending";
import { normalizePlate } from "./plate";

// What was entered does not count: the wash is voided or something else is recorded.
// The item stays until the worker closes it.
export interface Conflict {
  // The version of the item it was found for.
  savedAt: string;
  entered: string;
  recorded: string;
  hint: string;
}

type Outcome = { remove: string } | { conflict: Omit<Conflict, "savedAt"> } | null;

const amountOf = (item: PendingItem) => Number(item.price.replace(",", "."));

const describeExtras = (item: PendingItem) => (item.extras ?? []).map((x) => ` · + ${x.name}`).join("");

const describeStart = (item: PendingItem) =>
  `${normalizePlate(item.plate)} · ${item.serviceName} · ${item.bayName}`;

const describeCharge = (amount: number, method: PaymentMethod) => `${formatRsd(amount)} · ${PAYMENT[method]}`;

// What the server already knows about an unsent item; null keeps it.
function outcome(item: PendingItem, wash: Wash): Outcome {
  const entered =
    item.kind === "extra"
      ? `+ ${item.extras![0].name} ${formatRsd(item.extras![0].priceRsd)}`
      : item.kind === "start" || item.paymentMethod === null
        ? describeStart(item)
        : describeCharge(amountOf(item), item.paymentMethod) + describeExtras(item);
  const added = new Set(wash.extras?.map((x) => x.id));

  // Voided is never settled silently, also when the data match.
  if (wash.status === 2) {
    const hint = item.kind === "start" ? "Ako se auto pere, unesite novo pranje." : "Ako je novac uzet, javite vlasniku.";
    return { conflict: { entered, recorded: "Stornirano", hint } };
  }
  if (item.kind === "start") {
    const same =
      normalizePlate(item.plate) === wash.plateNumber && item.serviceId === wash.service.id && item.bayId === wash.bay.id;
    if (same) return { remove: "Pranje je već zapisano." };
    return {
      conflict: {
        entered,
        recorded: `${wash.plateNumber} · ${wash.service.name} · ${wash.bay.name}`,
        hint: "Na serveru je pranje sa drugim podacima. Proverite karticu; pogrešno pranje stornira vlasnik.",
      },
    };
  }
  if (item.kind === "extra") {
    const [{ id, serviceId }] = item.extras!;
    if (added.has(id)) return { remove: "Usluga je već dodata." };
    // The server refuses the same service twice, so this can never be sent.
    if (serviceId === wash.service.id || wash.extras?.some((x) => x.service.id === serviceId)) {
      return {
        conflict: {
          entered,
          recorded: "Ova usluga je već na pranju.",
          hint: "Vaš unos nije dodat drugi put. Proverite karticu pa zatvorite upozorenje.",
        },
      };
    }
  }
  if (wash.status !== 1 || wash.priceRsd === null || wash.paymentMethod === null) return null;
  const recorded =
    describeCharge(wash.priceRsd, wash.paymentMethod) + (wash.extras ?? []).map((x) => ` · + ${x.service.name}`).join("");
  if (item.kind === "extra") {
    return {
      conflict: {
        entered,
        recorded,
        hint: "Pranje je naplaćeno bez ove usluge. Ako je novac za nju uzet, koristite „Ispravi“ na kartici (istog dana) ili javite vlasniku.",
      },
    };
  }
  const complete = (item.extras ?? []).every((x) => added.has(x.id));
  if (wash.paymentMethod === item.paymentMethod && wash.priceRsd === amountOf(item) && complete) {
    return { remove: item.kind === "finish" ? "Naplata je već zapisana." : "Ispravka je već zapisana." };
  }
  // A correction is meant to differ from what the server has.
  if (item.kind === "correct" || item.paymentMethod === null) return null;
  return {
    conflict: {
      entered,
      recorded,
      hint: "Ako zapisano nije tačno, koristite „Ispravi“ na kartici (istog dana) ili javite vlasniku.",
    },
  };
}

interface Options {
  slug: string;
  today: string | null;
  // The washes of the shown day; a new list means the day was loaded again.
  date: string | null;
  washes: Wash[] | null;
  // The item open in a panel is left alone: the panel is sending it.
  openKey: string | null;
}

export function usePending({ slug, today, date, washes, openKey }: Options) {
  const raw = useSyncExternalStore(
    subscribePending,
    () => readRaw(slug),
    () => null,
  );
  const items = useMemo(() => parsePending(raw), [raw]);
  const [resolved, setResolved] = useState<{ key: string; message: string }[]>([]);
  const [conflicts, setConflicts] = useState<Record<string, Conflict>>({});
  const open = useRef(openKey);
  const running = useRef(false);

  useEffect(() => {
    open.current = openKey;
  });

  useEffect(() => {
    if (!washes || !today || !date || running.current) return;
    const unsent = parsePending(readRaw(slug)).filter((item) => pendingKey(item) !== open.current);
    if (unsent.length === 0) return;

    async function check() {
      running.current = true;
      const days = new Set([today!, ...unsent.flatMap((item) => item.days)]);
      days.delete(date!);
      const lists = await Promise.all([...days].map((day) => getWashes(day).catch(() => [])));
      const known = new Map([...lists.flat(), ...washes!].map((w) => [w.id, w]));
      for (const item of unsent) {
        const key = pendingKey(item);
        const wash = known.get(item.washId);
        if (!wash) continue;
        const result = outcome(item, wash);
        // Not if it was opened or sent again in the meantime.
        if (key === open.current || findPending(slug, key)?.savedAt !== item.savedAt) continue;
        setConflicts((current) => {
          const next = { ...current };
          if (result && "conflict" in result) next[key] = { ...result.conflict, savedAt: item.savedAt };
          else delete next[key];
          return next;
        });
        if (!result || !("remove" in result)) continue;
        removePending(slug, key);
        const message = `${item.plate}: ${result.remove}`;
        setResolved((current) => [...current.filter((r) => r.key !== key), { key, message }]);
      }
      running.current = false;
    }
    check();
  }, [slug, today, date, washes]);

  return {
    items,
    // Only for the version of the item that was checked.
    conflicts: Object.fromEntries(
      items.flatMap((item) => {
        const found = conflicts[pendingKey(item)];
        return found?.savedAt === item.savedAt ? [[pendingKey(item), found]] : [];
      }),
    ) as Record<string, Conflict>,
    resolved,
    dismiss: (key: string) => setResolved((current) => current.filter((r) => r.key !== key)),
  };
}
