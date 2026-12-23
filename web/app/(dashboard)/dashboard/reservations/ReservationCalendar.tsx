import { BayItem, ReservationItem } from "@/lib/dashboard-api";
import { belgradeTimeString } from "@/lib/date-format";

const STATUS_COLORS: Record<number, string> = {
  // Mixed with the surface, not transparent: the hour lines stay behind the block.
  0: "bg-[color-mix(in_srgb,var(--wb-pending)_8%,var(--wb-surface))] border-[var(--wb-pending)]/40 text-[var(--wb-pending)]",
  1: "bg-[color-mix(in_srgb,var(--wb-accent-text)_8%,var(--wb-surface))] border-[var(--wb-accent-text)]/40 text-[var(--wb-accent-text)]",
  2: "bg-[color-mix(in_srgb,var(--wb-progress)_8%,var(--wb-surface))] border-[var(--wb-progress)]/40 text-[var(--wb-progress)]",
  3: "bg-[color-mix(in_srgb,var(--wb-success)_5%,var(--wb-surface))] border-[var(--wb-success)]/40 text-[var(--wb-success)]",
  4: "bg-[var(--wb-surface-muted)] border-[var(--wb-border)] text-[var(--wb-muted)]",
  // Dashed, so it is not told from "pending" by the hue alone.
  5: "border-dashed bg-[var(--wb-surface)] border-[var(--wb-warning)] text-[var(--wb-warning)]",
};

const HOURS = Array.from({ length: 11 }, (_, i) => i + 8); // 8–18

type Props = { reservations: ReservationItem[]; bays: BayItem[] };

export function ReservationCalendar({ reservations, bays: allBays }: Props) {
  // Every active bay, and a switched-off one that still has a reservation that day.
  const bays = Array.from(
    new Map([
      ...allBays.filter((b) => b.isActive).map((b) => [b.id, b.name] as const),
      ...reservations.map((r) => [r.bay.id, r.bay.name] as const),
    ]),
  ).map(([id, name]) => ({ id, name }));

  if (bays.length === 0) {
    return (
      <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-8 text-center text-sm text-[var(--wb-muted)]">
        Nema aktivnih boksova.
      </div>
    );
  }

  function getTop(startsAt: string): number {
    const [hour, minute] = belgradeTimeString(new Date(startsAt)).split(":").map(Number);
    return ((hour - 8) * 60 + minute) * (64 / 60);
  }

  function getHeight(startsAt: string, endsAt: string): number {
    const diff =
      (new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 60000;
    return diff * (64 / 60);
  }

  return (
    <div className="overflow-auto rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)]">
      {reservations.length === 0 && (
        <p className="border-b border-[var(--wb-border)] p-3 text-center text-sm text-[var(--wb-muted)]">
          Nema rezervacija za izabrani dan.
        </p>
      )}
      <div className="flex">
        {/* Vremenska osa */}
        <div className="w-14 shrink-0 border-r border-[var(--wb-border)]">
          <div className="h-10 border-b border-[var(--wb-border)]" />
          {HOURS.map((h) => (
            <div
              key={h}
              className="flex h-16 items-start justify-end pr-2 pt-1 text-xs text-[var(--wb-muted)]"
            >
              {h}:00
            </div>
          ))}
        </div>

        {/* Kolone po boksovima */}
        {bays.map((bay) => {
          const bayReservations = reservations.filter(
            (r) => r.bay.id === bay.id
          );
          return (
            <div key={bay.id} className="min-w-0 flex-1 border-r border-[var(--wb-border)] last:border-r-0">
              {/* Header */}
              <div className="flex h-10 items-center justify-center overflow-hidden border-b border-[var(--wb-border)] px-1 text-center text-xs font-semibold text-[var(--wb-muted)]">
                {bay.name}
              </div>
              {/* Grid */}
              <div className="relative" style={{ height: `${HOURS.length * 64}px` }}>
                {HOURS.map((h) => (
                  <div
                    key={h}
                    className="absolute w-full border-b border-[var(--wb-border)]"
                    style={{ top: `${(h - 8) * 64}px`, height: "64px" }}
                  />
                ))}
                {bayReservations.map((r) => (
                  <div
                    key={r.id}
                    className={`absolute left-1 right-1 overflow-hidden rounded border px-1.5 py-1 text-xs ${STATUS_COLORS[r.status]}`}
                    style={{
                      top: `${getTop(r.startsAt)}px`,
                      height: `${getHeight(r.startsAt, r.endsAt)}px`,
                    }}
                  >
                    <div className="truncate font-medium">{r.customer.name}</div>
                    <div className="truncate">{r.service.name}</div>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}