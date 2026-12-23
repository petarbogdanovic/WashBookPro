// Starts, finishes and corrections that the server has not confirmed, kept on
// the tablet per tenant. Never a PIN, a token or anything about the customer.
import type { PaymentMethod } from "@/lib/terminal-api";

export type PendingKind = "start" | "finish" | "correct" | "extra";

// An added service as entered; name and price are for showing it without a connection.
export interface PendingExtra {
  id: string;
  serviceId: string;
  name: string;
  priceRsd: number;
}

export interface PendingItem {
  kind: PendingKind;
  washId: string;
  reservationId: string | null;
  plate: string;
  serviceId: string;
  serviceName: string;
  bayId: string;
  bayName: string;
  // Only for a finish or a correction.
  paymentMethod: PaymentMethod | null;
  price: string;
  reason: string;
  listPriceRsd: number | null;
  startedAt: string | null;
  // What the server had when a correction was entered.
  oldPriceRsd: number | null;
  oldPaymentMethod: PaymentMethod | null;
  savedAt: string;
  // Belgrade days on which it was sent: the wash is listed on one of them.
  days: string[];
  // Exactly one for "extra", those sent with a "finish". Left out when there are none.
  extras?: PendingExtra[];
}

export const PENDING_LABEL: Record<PendingKind, string> = {
  start: "Početak",
  finish: "Naplata",
  correct: "Ispravka",
  extra: "Usluga",
};

// A wash can have several unsent services, so each has its own key.
export const extraKey = (washId: string, extraId: string) => `extra:${washId}:${extraId}`;
export const pendingKey = (item: Pick<PendingItem, "kind" | "washId" | "extras">) =>
  item.kind === "extra" ? extraKey(item.washId, item.extras![0].id) : `${item.kind}:${item.washId}`;

const VERSION = 1;
const CHANGED = "washbook-pending";
const storageKey = (slug: string) => `washbook_terminal_pending:${slug}`;
// Used when the tablet refuses to write (full or blocked storage).
const memory = new Map<string, string>();

export function readRaw(slug: string): string | null {
  try {
    return memory.get(slug) ?? localStorage.getItem(storageKey(slug));
  } catch {
    return memory.get(slug) ?? null;
  }
}

const isText = (v: unknown) => typeof v === "string";
const isTextOrNull = (v: unknown) => v === null || isText(v);
const isNumberOrNull = (v: unknown) => v === null || typeof v === "number";
const isMethod = (v: unknown) => v === null || v === 0 || v === 1;

function isExtra(value: unknown): value is PendingExtra {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return [v.id, v.serviceId, v.name].every(isText) && typeof v.priceRsd === "number";
}

function isItem(value: unknown): value is PendingItem {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.kind === "start" || v.kind === "finish" || v.kind === "correct" || v.kind === "extra") &&
    (v.extras === undefined || (Array.isArray(v.extras) && v.extras.every(isExtra))) &&
    (v.kind !== "extra" || (Array.isArray(v.extras) && v.extras.length === 1)) &&
    [v.washId, v.plate, v.serviceId, v.serviceName, v.bayId, v.bayName, v.price, v.reason, v.savedAt].every(isText) &&
    [v.reservationId, v.startedAt].every(isTextOrNull) &&
    [v.listPriceRsd, v.oldPriceRsd].every(isNumberOrNull) &&
    [v.paymentMethod, v.oldPaymentMethod].every(isMethod) &&
    Array.isArray(v.days) &&
    v.days.every((d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))
  );
}

// Anything unreadable or from another version is ignored.
export function parsePending(raw: string | null): PendingItem[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as { v?: unknown; items?: unknown };
    return data?.v === VERSION && Array.isArray(data.items) ? data.items.filter(isItem) : [];
  } catch {
    return [];
  }
}

function write(slug: string, items: PendingItem[]) {
  const raw = JSON.stringify({ v: VERSION, items });
  try {
    localStorage.setItem(storageKey(slug), raw);
    memory.delete(slug);
  } catch {
    memory.set(slug, raw);
  }
  window.dispatchEvent(new Event(CHANGED));
}

export const findPending = (slug: string, key: string) =>
  parsePending(readRaw(slug)).find((item) => pendingKey(item) === key);

// Added services of this wash that are saved but not confirmed, from any item.
export function unsentExtras(slug: string, washId: string): PendingExtra[] {
  const all = parsePending(readRaw(slug))
    .filter((item) => item.washId === washId)
    .flatMap((item) => item.extras ?? []);
  return [...new Map(all.map((x) => [x.id, x])).values()];
}

export function savePending(slug: string, item: PendingItem) {
  const items = parsePending(readRaw(slug));
  const at = items.findIndex((other) => pendingKey(other) === pendingKey(item));
  if (at < 0) items.push(item);
  else items[at] = { ...item, days: [...new Set([...items[at].days, ...item.days])].slice(-10) };
  write(slug, items);
}

export function removePending(slug: string, key: string) {
  const items = parsePending(readRaw(slug));
  const rest = items.filter((item) => pendingKey(item) !== key);
  if (rest.length !== items.length) write(slug, rest);
}

export function subscribePending(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onChange);
  };
}
