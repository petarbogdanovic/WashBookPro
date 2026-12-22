"use client";

import { type TerminalReservation, type ReservationStatus } from "@/lib/terminal-api";
import { formatTimeSr } from "@/lib/date-format";

// Past days are read-only, future days allow only cancelling (by phone).
export type DayMode = "past" | "today" | "future";

interface Props {
  reservation: TerminalReservation;
  mode: DayMode;
  loading: boolean;
  onStatusChange: (id: string, status: ReservationStatus) => void;
  onCancel: (reservation: TerminalReservation) => void;
}

export default function ReservationCard({ reservation: r, mode, loading, onStatusChange, onCancel }: Props) {
  const dropped = r.status === 4 || r.status === 5;
  // Pending (0) is legacy data and behaves like Confirmed.
  const scheduled = r.status === 0 || r.status === 1;
  const canStart = scheduled && mode === "today";
  const canCancel = scheduled && mode !== "past";
  const canFinish = r.status === 2 && mode === "today";

  return (
    <article
      className={`rounded-2xl border border-[var(--wb-border)] p-4 text-base ${
        dropped ? "bg-[var(--wb-surface-muted)] text-[var(--wb-muted)]" : "bg-[var(--wb-surface)]"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className={`font-mono font-semibold ${dropped ? "text-lg" : "text-2xl"}`}>
          {formatTimeSr(r.startsAt)} – {formatTimeSr(r.endsAt)}
        </p>
        {dropped && (
          <span className="rounded-full border border-[var(--wb-border-strong)] px-3 py-0.5">
            {r.status === 5 ? "Nije došao" : "Otkazano"}
          </span>
        )}
      </div>

      <p className={`mt-1 font-semibold break-words ${dropped ? "text-lg" : "text-xl"}`}>{r.customer.name}</p>
      <p className="text-lg">{r.service.name}</p>
      <p className="text-[var(--wb-muted)]">
        {r.bay.name} · {r.service.priceRsd.toLocaleString("sr-Latn-RS")} RSD
      </p>
      <p className="text-[var(--wb-muted)]">{r.customer.phone}</p>
      {r.notes && <p className="italic text-[var(--wb-muted)] break-words">&quot;{r.notes}&quot;</p>}

      {(canStart || canCancel || canFinish) && (
        <div className="mt-4 flex flex-wrap gap-3">
          {canStart && (
            <ActionButton onClick={() => onStatusChange(r.id, 2)} loading={loading}>
              ▶ Počni
            </ActionButton>
          )}
          {canFinish && (
            <ActionButton onClick={() => onStatusChange(r.id, 3)} loading={loading}>
              ✓ Završi
            </ActionButton>
          )}
          {canCancel && (
            <ActionButton onClick={() => onCancel(r)} loading={loading} danger>
              ✗ Otkaži
            </ActionButton>
          )}
        </div>
      )}
    </article>
  );
}

interface ActionButtonProps {
  onClick: () => void;
  loading: boolean;
  danger?: boolean;
  children: React.ReactNode;
}

function ActionButton({ onClick, loading, danger, children }: ActionButtonProps) {
  return (
    <button
      onClick={onClick}
      disabled={loading}
      className={`min-h-14 min-w-24 flex-1 whitespace-nowrap rounded-xl px-3 text-lg font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
        danger
          ? "border-2 border-[var(--wb-danger)] text-[var(--wb-danger)]"
          : "bg-[var(--wb-accent)] text-[var(--wb-on-accent)]"
      }`}
    >
      {loading ? "..." : children}
    </button>
  );
}
