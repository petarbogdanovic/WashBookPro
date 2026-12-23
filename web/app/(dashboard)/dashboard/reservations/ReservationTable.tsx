import { ReservationItem } from "@/lib/dashboard-api";
import { formatTimeSr } from "@/lib/date-format";

export const STATUS_LABELS: Record<number, string> = {
  0: "Na čekanju",
  1: "Potvrđena",
  2: "U toku",
  3: "Završena",
  4: "Otkazana",
  5: "Nije došao",
};

const STATUS_COLORS: Record<number, string> = {
  0: "bg-[var(--wb-pending)]/5 text-[var(--wb-pending)]",
  1: "bg-[var(--wb-accent-text)]/5 text-[var(--wb-accent-text)]",
  2: "bg-[var(--wb-progress)]/5 text-[var(--wb-progress)]",
  3: "bg-[var(--wb-success)]/5 text-[var(--wb-success)]",
  4: "bg-[var(--wb-surface-muted)] text-[var(--wb-muted)]",
  5: "bg-[var(--wb-warning)]/5 text-[var(--wb-warning)]",
};

type Props = { reservations: ReservationItem[] };

export function ReservationTable({ reservations }: Props) {
  if (reservations.length === 0) {
    return (
      <div className="rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)] p-8 text-center text-sm text-[var(--wb-muted)]">
        Nema rezervacija za izabrani dan.
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface)]">
      <table className="w-full text-sm text-[var(--wb-fg)] max-lg:block">
        <thead className="border-b border-[var(--wb-border)] bg-[var(--wb-bg)] max-lg:hidden">
          <tr>
            <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Vreme</th>
            <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Mušterija</th>
            <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Usluga</th>
            <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Boks</th>
            <th className="px-4 py-3 text-left font-medium text-[var(--wb-muted)]">Status</th>
            <th className="px-4 py-3 text-right font-medium text-[var(--wb-muted)]">Cena</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--wb-border)] max-lg:block">
          {reservations.map((r) => (
            <tr key={r.id} className="hover:bg-[var(--wb-bg)] max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:gap-x-3 max-lg:gap-y-1 max-lg:p-4 max-lg:wrap-break-word">
              <td className="px-4 py-3 max-lg:col-start-1 max-lg:row-start-1 max-lg:p-0 max-lg:font-semibold">
                {formatTimeSr(r.startsAt)}
                {" — "}
                {formatTimeSr(r.endsAt)}
              </td>
              <td className="px-4 py-3 max-lg:col-span-2 max-lg:row-start-2 max-lg:p-0">
                <div className="font-medium">{r.customer.name}</div>
                <div className="text-xs text-[var(--wb-muted)]">{r.customer.phone}</div>
              </td>
              <td className="px-4 py-3 max-lg:col-start-1 max-lg:row-start-3 max-lg:p-0">{r.service.name}</td>
              <td className="px-4 py-3 max-lg:col-start-1 max-lg:row-start-4 max-lg:p-0 max-lg:text-[var(--wb-muted)]">{r.bay.name}</td>
              <td className="px-4 py-3 max-lg:col-start-2 max-lg:row-start-1 max-lg:justify-self-end max-lg:p-0">
                <span
                  className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLORS[r.status]}`}
                >
                  {STATUS_LABELS[r.status]}
                </span>
              </td>
              <td className="px-4 py-3 text-right max-lg:col-start-2 max-lg:row-start-3 max-lg:p-0">
                {r.service.priceRsd.toLocaleString("sr-Latn-RS")} RSD
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}