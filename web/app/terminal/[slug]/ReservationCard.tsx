"use client";

import { type TerminalReservation } from "@/lib/terminal-api";
import { formatTimeSr } from "@/lib/date-format";

// Past days are read-only, future days allow only cancelling (by phone).
export type DayMode = "past" | "today" | "future";

interface Props {
  reservation: TerminalReservation;
  mode: DayMode;
  loading: boolean;
  now: number;
  onStart: (reservation: TerminalReservation) => void;
  onCancel: (reservation: TerminalReservation) => void;
  onNoShow: (reservation: TerminalReservation) => void;
}

export default function ReservationCard({ reservation: r, mode, loading, now, onStart, onCancel, onNoShow }: Props) {
  const dropped = r.status === 4 || r.status === 5;
  // Pending (0) is legacy data and behaves like Confirmed.
  const scheduled = r.status === 0 || r.status === 1;
  const canStart = scheduled && mode === "today";
  const canCancel = scheduled && mode !== "past";
  const canNoShow = canStart && new Date(r.startsAt).getTime() <= now;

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

      {(canStart || canCancel) && (
        <div className="mt-4 flex flex-wrap gap-3">
          {/* "Počni" is alone on its row when there are three, so it stays the main one. */}
          {canStart && (
            <ActionButton onClick={() => onStart(r)} loading={loading} wide={canNoShow}>
              ▶ Počni
            </ActionButton>
          )}
          {canCancel && (
            <ActionButton onClick={() => onCancel(r)} loading={loading} danger>
              ✗ Otkaži
            </ActionButton>
          )}
          {canNoShow && (
            <ActionButton onClick={() => onNoShow(r)} loading={loading} quiet>
              Nije došao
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
  quiet?: boolean;
  wide?: boolean;
  children: React.ReactNode;
}

function ActionButton({ onClick, loading, danger, quiet, wide, children }: ActionButtonProps) {
  return (
    <button
      onClick={onClick}
      disabled={loading}
      className={`min-h-14 min-w-fit flex-1 whitespace-nowrap rounded-xl px-3 text-lg font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${wide ? "basis-full" : ""} ${
        danger
          ? "border-2 border-[var(--wb-danger)] text-[var(--wb-danger)]"
          : quiet
            ? "border-2 border-[var(--wb-border-strong)]"
            : "bg-[var(--wb-accent)] text-[var(--wb-on-accent)]"
      }`}
    >
      {loading ? "..." : children}
    </button>
  );
}
