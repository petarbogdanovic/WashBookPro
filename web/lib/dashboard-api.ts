import { apiFetch } from "@/lib/api";
import { ReservationCreatedBy, type PaymentMethod, type Wash } from "@/lib/terminal-api";
import type { OpeningHoursDay } from "@/lib/opening-hours";

export type BayItem = {
  id: string;
  name: string;
  isActive: boolean;
};

export type ReservationItem = {
  id: string;
  startsAt: string;
  endsAt: string;
  status: number;
  notes: string | null;
  createdBy: ReservationCreatedBy;
  bay: { id: string; name: string };
  service: { id: string; name: string; durationMinutes: number; priceRsd: number };
  customer: { id: string; name: string; phone: string };
};

export type StatsResponse = {
  today: {
    total: number;
    completed: number;
    cancelled: number;
    pending: number;
    revenueRsd: number;
  };
  month: {
    total: number;
    completed: number;
    revenueRsd: number;
  };
};

export async function getDashboardReservations(date: string): Promise<ReservationItem[]> {
  return apiFetch<ReservationItem[]>(`/reservations?date=${date}`);
}

export async function getDashboardBays(): Promise<BayItem[]> {
  return apiFetch<BayItem[]>(`/bays`);
}

export async function getDashboardStats(date: string): Promise<StatsResponse> {
  return apiFetch<StatsResponse>(`/reservations/stats?date=${date}`);
}

export async function createBay(name: string): Promise<BayItem> {
  return apiFetch<BayItem>(`/bays`, { method: "POST", body: { name } });
}

export async function updateBay(id: string, data: { name?: string; isActive?: boolean }): Promise<BayItem> {
  return apiFetch<BayItem>(`/bays/${id}`, { method: "PATCH", body: data });
}

export async function deleteBay(id: string): Promise<void> {
  return apiFetch<void>(`/bays/${id}`, { method: "DELETE" });
}

export type WorkerItem = {
  id: string;
  name: string;
  isActive: boolean;
  isLocked: boolean;
};

export async function getWorkers(): Promise<WorkerItem[]> {
  return apiFetch<WorkerItem[]>(`/workers`);
}

export async function createWorker(name: string, pin: string): Promise<WorkerItem> {
  return apiFetch<WorkerItem>(`/workers`, { method: "POST", body: { name, pin } });
}

export async function updateWorker(id: string, data: { name?: string; isActive?: boolean }): Promise<WorkerItem> {
  return apiFetch<WorkerItem>(`/workers/${id}`, { method: "PATCH", body: data });
}

// Also unlocks a locked worker.
export async function setWorkerPin(id: string, pin: string): Promise<void> {
  return apiFetch<void>(`/workers/${id}/pin`, { method: "PUT", body: { pin } });
}

export type ServiceItem = {
  id: string;
  name: string;
  vehicleCategory: string;
  serviceType: string;
  durationMinutes: number;
  priceRsd: number;
  isActive: boolean;
};

export async function getServices(): Promise<ServiceItem[]> {
  return apiFetch<ServiceItem[]>(`/services/manage`);
}

export async function createService(data: {
  name: string;
  vehicleCategory: string;
  serviceType: string;
  durationMinutes: number;
  priceRsd: number;
}): Promise<ServiceItem> {
  return apiFetch<ServiceItem>(`/services`, { method: "POST", body: data });
}

export async function toggleService(id: string, isActive: boolean): Promise<ServiceItem> {
  return apiFetch<ServiceItem>(`/services/${id}`, { method: "PATCH", body: { isActive } });
}

export async function deactivateService(id: string): Promise<void> {
  return apiFetch<void>(`/services/${id}`, { method: "DELETE" });
}

// ── Daily report, cash count and audit (owner only) ────────────
// All money is RSD; `date` is a Belgrade calendar day.

type Named = { id: string; name: string };

export type CashCountInput = {
  openingCashRsd: number;
  countedCashRsd: number;
  posCardRsd: number | null;
  note: string | null;
};

export type CashCount = CashCountInput & {
  savedAt: string;
  expectedCashRsd: number;
  // Counted minus expected: negative means money is missing.
  cashDifferenceRsd: number;
  cardDifferenceRsd: number | null;
};

export type AttentionItem = {
  kind: string;
  at: string;
  washId: string | null;
  reservationId: string | null;
  plateNumber: string | null;
  customerName: string | null;
  customerPhone: string | null;
  worker: Named | null;
  text: string;
};

export type DailyReport = {
  date: string;
  totals: {
    count: number;
    listRsd: number;
    revenueRsd: number;
    discountRsd: number;
    cashRsd: number;
    cardRsd: number;
    inProgressCount: number;
    voidedCount: number;
  };
  byWorker: { worker: Named; count: number; revenueRsd: number; cashRsd: number; cardRsd: number }[];
  byService: { service: Named; count: number; listRsd: number }[];
  cash: CashCount | null;
  suggestedOpeningCashRsd: number;
  attention: AttentionItem[];
};

export type AuditValue = string | number | boolean | object | null;

export type AuditItem = {
  id: string;
  at: string;
  action: string;
  important: boolean;
  actor: { kind: string; name: string | null };
  subject: { type: string; id: string; label: string | null };
  changes: { field: string; old: AuditValue; new: AuditValue }[];
  reason: string | null;
};

export type AuditPage = { items: AuditItem[]; next: string | null };

export async function getDailyReport(date: string): Promise<DailyReport> {
  return apiFetch<DailyReport>(`/reports/daily?date=${date}`);
}

export async function saveCashCount(date: string, data: CashCountInput): Promise<CashCount> {
  return apiFetch<CashCount>(`/reports/daily/${date}/cash`, { method: "PUT", body: data });
}

export async function voidWash(id: string, reason: string): Promise<Wash> {
  return apiFetch<Wash>(`/washes/${id}/void`, { method: "POST", body: { reason } });
}

// The terminal has its own correctWash, which needs a worker's PIN token.
export async function correctWashAsOwner(
  id: string,
  data: { paymentMethod: PaymentMethod; priceRsd: number; reason: string },
): Promise<Wash> {
  return apiFetch<Wash>(`/washes/${id}`, { method: "PATCH", body: data });
}

export async function getAudit(date: string, important: boolean, before?: string): Promise<AuditPage> {
  const query = new URLSearchParams({ date, important: String(important) });
  if (before) query.set("before", before);
  return apiFetch<AuditPage>(`/audit?${query}`);
}

// ── Wash settings and branding (owner only) ────────────────────

export type TenantSettingsInput = {
  name: string;
  address: string | null;
  phone: string | null;
  brandColor: string | null;
};

export type TenantSettings = TenantSettingsInput & { slug: string; logoVersion: string | null };

export async function getTenantSettings(): Promise<TenantSettings> {
  return apiFetch<TenantSettings>(`/tenant/settings`);
}

export async function saveTenantSettings(data: TenantSettingsInput): Promise<TenantSettings> {
  return apiFetch<TenantSettings>(`/tenant/settings`, { method: "PUT", body: data });
}

export async function uploadTenantLogo(file: File): Promise<{ logoVersion: string }> {
  return apiFetch<{ logoVersion: string }>(`/tenant/logo`, { method: "PUT", body: file });
}

export async function deleteTenantLogo(): Promise<void> {
  return apiFetch<void>(`/tenant/logo`, { method: "DELETE" });
}

export async function getOpeningHours(): Promise<OpeningHoursDay[]> {
  return apiFetch<OpeningHoursDay[]>(`/tenant/opening-hours`);
}

export async function saveOpeningHours(week: OpeningHoursDay[]): Promise<OpeningHoursDay[]> {
  return apiFetch<OpeningHoursDay[]>(`/tenant/opening-hours`, { method: "PUT", body: week });
}
