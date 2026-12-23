import type { AuditItem, AuditValue } from "@/lib/dashboard-api";
import { formatTimeSr, formatWeekdayLongSr } from "@/lib/date-format";
import { formatRsd, PAYMENT } from "@/app/terminal/[slug]/money";
import { STATUS_LABELS } from "../reservations/ReservationTable";

const WASH_STATUS = ["U toku", "Završeno", "Stornirano"];

const FIELDS: Record<string, string> = {
  priceRsd: "cena",
  listPriceRsd: "ukupno po cenovniku",
  paymentMethod: "plaćanje",
  priceReason: "obrazloženje cene",
  plateNumber: "tablica",
  serviceName: "usluga",
  bayName: "boks",
  workerName: "radnik",
  status: "status",
  openingCashRsd: "početno stanje kase",
  countedCashRsd: "izbrojano u kasi",
  posCardRsd: "zbir sa POS terminala",
  note: "napomena",
  lockedUntil: "zaključan do",
  name: "naziv",
  address: "adresa",
  brandColor: "boja",
};

const MONEY = ["priceRsd", "listPriceRsd", "openingCashRsd", "countedCashRsd", "posCardRsd"];
// Internal references, and instants that repeat the time of the row.
const HIDDEN = /^(id|.*Id|startedAt|completedAt|voidedAt|savedAt|date)$/;

function value(field: string, raw: AuditValue, subject: string): string {
  if (raw == null || raw === "") return "—";
  if (typeof raw === "boolean") return raw ? "da" : "ne";
  if (typeof raw === "object") return "(više podataka)";
  if (MONEY.includes(field) && typeof raw === "number") return formatRsd(raw);
  if (field === "paymentMethod") return PAYMENT[Number(raw)] ?? String(raw);
  if (field === "status") {
    const labels: Record<number, string> = subject === "Reservation" ? STATUS_LABELS : WASH_STATUS;
    return labels[Number(raw)] ?? String(raw);
  }
  if (field === "lockedUntil") return formatTimeSr(String(raw));
  return String(raw);
}

function changeText({ field, old, new: next }: AuditItem["changes"][number], subject: string) {
  if (field === "lockoutCount") return `zaključavanje po redu: ${value(field, next, subject)}`;
  const label = FIELDS[field] ?? "drugi podatak";
  if (old == null) return `${label} ${value(field, next, subject)}`;
  return `${label} ${value(field, old, subject)} → ${value(field, next, subject)}`;
}

const HEADLINES: Record<string, string> = {
  "wash.started": "početak pranja",
  "wash.completed": "naplata pranja",
  "wash.corrected": "ispravka naplate",
  "wash.voided": "storniranje pranja",
  "wash.extra_added": "dodata usluga",
  "reservation.status": "promena rezervacije",
  "worker.locked": "PIN zaključan posle pogrešnih pokušaja",
  "cash.saved": "brojanje kase",
  "tenant.name": "promena naziva",
  "tenant.address": "promena adrese",
  "tenant.phone": "promena telefona",
  "tenant.brand_color": "promena boje",
  "tenant.logo": "promena logoa",
  "tenant.opening_hours": "promena radnog vremena",
};

// Day (1 is Monday) to "08:00–18:00" or "zatvoreno". An unreadable entry is left out.
function weekHours(raw: AuditValue) {
  const hours = new Map<number, string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    // The server leaves out both times of a closed day.
    const { day, opensAt, closesAt } = (entry ?? {}) as { day?: unknown; opensAt?: unknown; closesAt?: unknown };
    if (typeof day !== "number" || ![1, 2, 3, 4, 5, 6, 7].includes(day)) continue;
    if (opensAt == null && closesAt == null) hours.set(day, "zatvoreno");
    else if (typeof opensAt === "string" && typeof closesAt === "string") hours.set(day, `${opensAt}–${closesAt}`);
  }
  return hours;
}

// "sreda: 08:00–18:00 → 10:00–13:00", one part per day that changed.
function hoursText({ old, new: next }: AuditItem["changes"][number]) {
  const before = weekHours(old);
  return [...weekHours(next)]
    .filter(([day, hours]) => before.get(day) !== hours)
    .map(([day, hours]) => {
      // 1 January 2024 was a Monday.
      const name = formatWeekdayLongSr(new Date(2024, 0, day));
      const earlier = before.get(day);
      return earlier ? `${name}: ${earlier} → ${hours}` : `${name}: ${hours}`;
    });
}

// The image versions say nothing to the owner, only whether there was one before and after.
function logoHeadline({ changes }: AuditItem) {
  const logo = changes.find((c) => c.field === "logoVersion");
  if (!logo) return null;
  if (logo.old == null) return "dodat logo";
  return logo.new == null ? "uklonjen logo" : "zamenjen logo";
}

// "naplata pranja, cena 1.500 RSD, plaćanje Keš": no field names and no JSON.
export function describe(item: AuditItem): string {
  // An added service is named in the headline, not listed as one more change.
  const extra = item.action === "wash.extra_added";
  const added = extra ? item.changes.find((c) => c.field === "serviceName")?.new : null;
  const parts = item.changes
    .filter((c) => !(extra && c.field === "serviceName"))
    .filter((c) => !HIDDEN.test(c.field))
    // The headline is all there is to say: no number is kept, and a version means nothing.
    .filter((c) => c.field !== "phoneChanged" && c.field !== "logoVersion")
    // The headline already says it.
    .filter((c) => !(c.field === "status" && item.action.startsWith("wash.")))
    // A correction repeats its reason as the reason of the price.
    .filter((c) => !(c.field === "priceReason" && (c.new === item.reason || c.new === null)))
    .flatMap((c) => {
      if (c.field === "openingHours") return hoursText(c);
      return extra && c.field === "priceRsd" && typeof c.new === "number"
        ? `cena dodatka ${formatRsd(c.new)}`
        : changeText(c, item.subject.type);
    });
  const title = (item.action === "tenant.logo" && logoHeadline(item)) || (HEADLINES[item.action] ?? "promena");
  const headline = [title, typeof added === "string" ? added : null].filter(Boolean).join(" ");
  return parts.length ? `${headline}, ${parts.join(", ")}` : headline;
}

export function actorName({ kind, name }: AuditItem["actor"]): string {
  if (kind === "terminal") return "Tablet (bez PIN-a)";
  if (kind === "owner") return name ?? "Vlasnik";
  return name ?? "Nepoznat nalog";
}

const SUBJECTS: Record<string, string> = {
  Wash: "Pranje",
  Reservation: "Rezervacija",
  Worker: "Radnik",
  CashCount: "Kasa",
  Tenant: "Podešavanja",
};

export const subjectText = ({ type, label }: AuditItem["subject"]) =>
  [SUBJECTS[type] ?? "Ostalo", label].filter(Boolean).join(" · ");
