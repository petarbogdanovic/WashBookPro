// What the success page shows stays in this tab: in the URL it could be forged,
// and it would end up in browser history and server logs.

export interface Booking {
  name: string;
  service: string;
  startsAt: string;
  endsAt: string;
  price: number;
  plate?: string;
  emailSent: boolean;
}

const key = (slug: string, id: string) => `washbook_booking_${slug}_${id}`;

// Used when storage is blocked or full: the page reached right after booking
// still shows it, until a reload.
const memory = new Map<string, string>();

export function saveBooking(slug: string, id: string, booking: Booking) {
  const stored = JSON.stringify(booking);
  memory.set(key(slug, id), stored);
  try {
    sessionStorage.setItem(key(slug, id), stored);
  } catch {}
}

// The stored text, so that repeated reads give the same value.
export function readStoredBooking(slug: string, id: string): string | null {
  try {
    const stored = sessionStorage.getItem(key(slug, id));
    if (stored !== null) return stored;
  } catch {}
  return memory.get(key(slug, id)) ?? null;
}

export function parseBooking(stored: string | null): Booking | null {
  if (!stored) return null;
  try {
    const booking = JSON.parse(stored) as Booking;
    return typeof booking.service === "string" && !Number.isNaN(Date.parse(booking.startsAt)) ? booking : null;
  } catch {
    return null;
  }
}
