import type { WashExtra } from "@/lib/terminal-api";
import { formatRsd } from "./money";

// Added services under the one the wash started with, and who added them.
export default function ExtraLines({ extras }: { extras: WashExtra[] }) {
  if (extras.length === 0) return null;
  return (
    <>
      {extras.map((x) => (
        <p key={x.id} className="text-lg break-words">
          + {x.service.name} <span className="font-mono whitespace-nowrap">{formatRsd(x.priceRsd)}</span>
        </p>
      ))}
      <p className="text-[var(--wb-muted)]">Dodato: {[...new Set(extras.map((x) => x.addedBy.name))].join(", ")}</p>
    </>
  );
}
