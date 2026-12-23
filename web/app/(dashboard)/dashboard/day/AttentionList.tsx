import type { AttentionItem } from "@/lib/dashboard-api";
import { Section } from "./Section";
import { formatWhen } from "./when";

const KINDS: Record<string, string> = {
  price_lowered: "Snižena cena",
  corrected: "Ispravljena naplata",
  voided: "Stornirano pranje",
  extra_added: "Dodata usluga",
  plate_differs: "Tablica se razlikuje od rezervacije",
  unfinished: "Pranje nije završeno",
  cancelled_after_start: "Otkazano posle početka termina",
  no_show: "Klijent nije došao",
  reservation_unresolved: "Rezervacija bez pranja",
  cancelled_same_day: "Otkazano na dan termina",
  cancelled_before_day: "Otkazano pre dana termina",
};

export function AttentionList({ items, date }: { items: AttentionItem[]; date: string }) {
  return (
    <Section title="Obratite pažnju" id="paznja">
      {items.length === 0 ? (
        <p className="text-sm text-[var(--wb-muted)]">Nema ničeg neobičnog.</p>
      ) : (
        <ul className="divide-y divide-[var(--wb-border)]">
          {items.map((item, index) => (
            <li key={index} className="space-y-0.5 py-3 text-sm break-words first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 font-medium text-[var(--wb-warning)]">{KINDS[item.kind] ?? "Za proveru"}</span>
                <span className="shrink-0 font-mono text-xs text-[var(--wb-muted)]">{formatWhen(item.at, date)}</span>
              </div>
              {item.plateNumber && <p className="font-mono font-semibold">{item.plateNumber}</p>}
              {item.customerName && <p>{item.customerName}</p>}
              {item.customerPhone && (
                <a
                  href={`tel:${item.customerPhone.replace(/[^\d+]/g, "")}`}
                  className="inline-flex min-h-11 items-center font-mono text-[var(--wb-accent-text)] underline"
                >
                  {item.customerPhone}
                </a>
              )}
              {item.worker && <p className="text-[var(--wb-muted)]">Radnik: {item.worker.name}</p>}
              <p>{item.text}</p>
              {item.kind === "reservation_unresolved" && (
                <p className="text-[var(--wb-muted)]">Pozovite kupca i proverite da li je auto opran.</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
