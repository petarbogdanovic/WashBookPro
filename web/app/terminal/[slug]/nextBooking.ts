import { formatTimeSr } from "@/lib/date-format";
import type { ServiceOption, TerminalReservation } from "@/lib/terminal-api";

interface Running {
  startedAt: string | null;
  bayId: string;
  reservationId: string | null;
}

// A warning, never a block: with these services the wash runs past the next
// reservation of its bay. Silent when a duration is not known.
export function nextBookingWarning(
  wash: Running,
  serviceIds: string[],
  services: ServiceOption[],
  // Today's reservations that still wait for their wash.
  bookings: TerminalReservation[],
): string | null {
  if (!wash.startedAt) return null;
  let minutes = 0;
  for (const id of serviceIds) {
    const duration = services.find((s) => s.id === id)?.durationMinutes;
    if (duration === undefined) return null;
    minutes += duration;
  }
  const start = Date.parse(wash.startedAt);
  const [next] = bookings
    .filter((b) => b.bay.id === wash.bayId && b.id !== wash.reservationId && Date.parse(b.startsAt) >= start)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  if (!next || start + minutes * 60_000 <= Date.parse(next.startsAt)) return null;
  return `Sledeća rezervacija na ovom boksu je u ${formatTimeSr(next.startsAt)}.`;
}
