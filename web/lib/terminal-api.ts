import { apiFetch } from "./api";

export type ReservationStatus = 0 | 1 | 2 | 3 | 4 | 5;
// 0=Pending, 1=Confirmed, 2=InProgress, 3=Completed, 4=Cancelled, 5=NoShow

export type ReservationCreatedBy = 0 | 1;
// 0=Customer, 1=Worker

export interface TerminalReservation {
  id: string;
  startsAt: string;
  endsAt: string;
  status: ReservationStatus;
  notes?: string;
  createdBy: ReservationCreatedBy;
  bay: { id: string; name: string };
  service: { id: string; name: string; durationMinutes: number; priceRsd: number };
  customer: { id: string; name: string; phone: string };
  plateNumber?: string | null;
}

// 0=InProgress, 1=Completed, 2=Voided
export type WashStatus = 0 | 1 | 2;
// 0=Cash, 1=Card
export type PaymentMethod = 0 | 1;

export interface TerminalWorker {
  id: string;
  name: string;
}

// A service added to a wash on top of the one it started with.
export interface WashExtra {
  id: string;
  service: { id: string; name: string };
  priceRsd: number;
  addedBy: TerminalWorker;
  addedAt: string;
}

// The id is made on the tablet, so a repeat adds nothing.
export interface ExtraPayload {
  id: string;
  serviceId: string;
}

export interface Wash {
  id: string;
  reservationId: string | null;
  plateNumber: string;
  status: WashStatus;
  startedAt: string;
  completedAt: string | null;
  listPriceRsd: number;
  priceRsd: number | null;
  priceReason: string | null;
  paymentMethod: PaymentMethod | null;
  voidedAt: string | null;
  voidReason: string | null;
  bay: { id: string; name: string };
  service: { id: string; name: string };
  startedBy: TerminalWorker;
  completedBy: TerminalWorker | null;
  // The last correction of the charge; `by` is null when the owner made it.
  // Absent from a backend that does not send it yet.
  lastCorrection?: { at: string; by: TerminalWorker | null } | null;
  // `listPriceRsd` includes these. Absent means none.
  extras?: WashExtra[];
}

export interface TerminalSession {
  token: string;
  expiresAt: string;
  worker: TerminalWorker;
}

export interface StartWashPayload {
  id: string;
  reservationId: string | null;
  bayId: string;
  serviceId: string;
  plateNumber: string;
}

export interface BayOption {
  id: string;
  name: string;
}

export interface ServiceOption {
  id: string;
  name: string;
  durationMinutes: number;
  priceRsd: number;
}

export interface WalkInPayload {
  bayId: string;
  serviceId: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  startsAt: string;
  notes?: string;
}

export async function getReservations(
  date: string,
  signal?: AbortSignal
): Promise<TerminalReservation[]> {
  return apiFetch<TerminalReservation[]>(`/reservations?date=${date}`, { signal });
}

export async function cancelReservation(id: string): Promise<void> {
  return apiFetch<void>(`/reservations/${id}`, { method: "DELETE" });
}

export async function getBays(tenantSlug: string): Promise<BayOption[]> {
  return apiFetch<BayOption[]>(`/bays/public?tenantSlug=${tenantSlug}`);
}

export async function getServices(tenantSlug: string): Promise<ServiceOption[]> {
  return apiFetch<ServiceOption[]>(`/services?tenantSlug=${tenantSlug}`);
}

export async function createWalkIn(
  payload: WalkInPayload
): Promise<{ id: string; status: ReservationStatus }> {
  return apiFetch(`/reservations/walk-in`, {
    method: "POST",
    body: payload,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

// A request on a tablet with a weak signal must not hang the entry.
const TIMEOUT_MS = 10_000;

export async function getWashes(date: string): Promise<Wash[]> {
  return apiFetch<Wash[]>(`/washes?date=${date}`);
}

export async function getWorkers(): Promise<TerminalWorker[]> {
  return apiFetch<TerminalWorker[]>(`/terminal/workers`);
}

export async function createTerminalSession(workerId: string, pin: string): Promise<TerminalSession> {
  return apiFetch<TerminalSession>(`/terminal/session`, {
    method: "POST",
    body: { workerId, pin },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

// An explicit token keeps apiFetch from refreshing and repeating: a 401 here
// means "ask for the PIN again", never "send it with the account token".
export async function startWash(payload: StartWashPayload, terminalToken: string): Promise<Wash> {
  return apiFetch<Wash>(`/washes`, {
    method: "POST",
    body: payload,
    token: terminalToken,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}


export interface ChargePayload {
  paymentMethod: PaymentMethod;
  priceRsd: number;
}

export async function completeWash(
  id: string,
  payload: ChargePayload & { priceReason: string | null; extras?: ExtraPayload[] },
  terminalToken: string,
): Promise<Wash> {
  return apiFetch<Wash>(`/washes/${id}/complete`, {
    method: "POST",
    body: payload,
    token: terminalToken,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

export async function addExtra(washId: string, payload: ExtraPayload, terminalToken: string): Promise<Wash> {
  return apiFetch<Wash>(`/washes/${washId}/extras`, {
    method: "POST",
    body: payload,
    token: terminalToken,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

export async function correctWash(
  id: string,
  payload: ChargePayload & { reason: string },
  terminalToken: string,
): Promise<Wash> {
  return apiFetch<Wash>(`/washes/${id}`, {
    method: "PATCH",
    body: payload,
    token: terminalToken,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

// The account token is enough: no money and no wash is involved.
export async function markNoShow(id: string): Promise<void> {
  return apiFetch<void>(`/reservations/${id}/no-show`, { method: "POST" });
}
