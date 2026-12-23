import type { DailyReport } from "@/lib/dashboard-api";
import { formatRsd } from "@/app/terminal/[slug]/money";
import { plural } from "./plural";
import { Section } from "./Section";

function Row({ name, count, amount, note }: { name: string; count: string; amount: number; note?: string }) {
  return (
    <li className="py-2 text-sm first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 font-medium break-words">{name}</span>
        <span className="shrink-0 tabular-nums">
          {count} · {formatRsd(amount)}
        </span>
      </div>
      {note && <p className="text-[var(--wb-muted)]">{note}</p>}
    </li>
  );
}

export function Breakdown({ report }: { report: DailyReport }) {
  const empty = <p className="text-sm text-[var(--wb-muted)]">Nema naplaćenih pranja.</p>;
  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
      <Section title="Po radnicima">
        {report.byWorker.length === 0 ? (
          empty
        ) : (
          <ul className="divide-y divide-[var(--wb-border)]">
            {report.byWorker.map((w) => (
              <Row
                key={w.worker.id}
                name={w.worker.name}
                count={plural(w.count, "pranje", "pranja")}
                amount={w.revenueRsd}
                note={`Keš ${formatRsd(w.cashRsd)} · kartica ${formatRsd(w.cardRsd)}`}
              />
            ))}
          </ul>
        )}
      </Section>
      <Section title="Po uslugama">
        {report.byService.length === 0 ? (
          empty
        ) : (
          <>
            <p className="text-sm text-[var(--wb-muted)]">Iznosi po cenovniku.</p>
            <ul className="divide-y divide-[var(--wb-border)]">
              {report.byService.map((s) => (
                <Row key={s.service.id} name={s.service.name} count={plural(s.count, "put", "puta")} amount={s.listRsd} />
              ))}
            </ul>
          </>
        )}
      </Section>
    </div>
  );
}
