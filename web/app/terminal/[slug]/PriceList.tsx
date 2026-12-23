import type { ServiceOption } from "@/lib/terminal-api";
import { formatRsd } from "./money";

// The server's refusal of a service that the wash has already.
export const TAKEN = "Ova usluga je već na pranju.";

interface Props {
  services: ServiceOption[];
  selectedId?: string;
  // Shown under a service, e.g. that it is already on the wash.
  note: (serviceId: string) => string | null;
  disabled?: (serviceId: string) => boolean;
  onPick: (service: ServiceOption) => void;
}

export default function PriceList({ services, selectedId, note, disabled, onPick }: Props) {
  if (services.length === 0) return <p className="text-lg text-[var(--wb-muted)]">Nema aktivnih usluga.</p>;
  return (
    <div role="group" aria-label="Cenovnik" className="grid grid-cols-2 gap-3">
      {services.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-pressed={selectedId === undefined ? undefined : s.id === selectedId}
          disabled={disabled?.(s.id)}
          onClick={() => onPick(s)}
          className={`flex min-h-20 min-w-0 flex-col items-start justify-center rounded-xl border-2 px-4 py-2 text-left disabled:opacity-40 ${
            s.id === selectedId
              ? "border-[var(--wb-accent)] bg-[var(--wb-accent)] text-[var(--wb-on-accent)]"
              : "border-[var(--wb-border-strong)] bg-[var(--wb-surface)]"
          }`}
        >
          <span className="text-lg font-semibold break-words">{s.name}</span>
          <span className="font-mono">{formatRsd(s.priceRsd)}</span>
          {note(s.id) && <span className="text-sm">{note(s.id)}</span>}
        </button>
      ))}
    </div>
  );
}
