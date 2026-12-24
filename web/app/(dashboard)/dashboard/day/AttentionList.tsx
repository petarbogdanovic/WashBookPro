import { useEffect, useId, useRef } from "react";
import { ChevronDown } from "lucide-react";
import type { AttentionItem } from "@/lib/dashboard-api";
import { focusRing, secondaryButton } from "../workers/styles";
import { card } from "./Section";
import { formatWhen } from "./when";

const TITLE = "Obratite pažnju";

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

interface Props {
  items: AttentionItem[];
  date: string;
  // Only matters below lg; in two columns the list is always shown.
  open: boolean;
  onToggle: () => void;
}

export function AttentionList({ items, date, open, onToggle }: Props) {
  const listId = useId();
  const title = `${TITLE} (${items.length})`;
  const listRef = useRef<HTMLUListElement>(null);

  // The wheel is held in the list only while it has something to scroll, otherwise
  // the page could not be scrolled from there. The rows are watched too: a reload
  // or a new line in one changes the height of the content, not of the list.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(() =>
      list.toggleAttribute("data-overflows", list.scrollHeight > list.clientHeight),
    );
    observer.observe(list);
    for (const row of list.children) observer.observe(row);
    return () => observer.disconnect();
  }, [items]);

  return (
    // In two columns the box is taken out of the flow, so the cash form alone sets
    // the height of the row and the list scrolls inside what is left.
    <div className="relative min-w-0">
      <section id="paznja" aria-label={TITLE} className={`${card} flex flex-col gap-3 p-4 lg:absolute lg:inset-0`}>
        <h2 className="font-semibold">
          {items.length === 0 ? (
            TITLE
          ) : (
            <>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                className={`${secondaryButton} w-full justify-between! text-base! lg:hidden`}
                onClick={onToggle}
              >
                {title}
                <ChevronDown className={`size-5 shrink-0 ${open ? "rotate-180" : ""}`} aria-hidden />
              </button>
              <span className="hidden lg:inline">{title}</span>
            </>
          )}
        </h2>
        {items.length === 0 ? (
          <p className="text-sm text-[var(--wb-muted)]">Nema ničeg neobičnog.</p>
        ) : (
          // The padding keeps the focus rings of the links from being cut off.
          <ul
            ref={listRef}
            id={listId}
            aria-label={TITLE}
            tabIndex={0}
            className={`${focusRing} divide-y divide-[var(--wb-border)] rounded-lg lg:-m-1.5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:p-1.5 lg:data-overflows:overscroll-contain ${open ? "" : "max-lg:hidden"}`}
          >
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
      </section>
    </div>
  );
}
