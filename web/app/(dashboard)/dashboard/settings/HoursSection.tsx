"use client";

import { useState } from "react";
import { saveOpeningHours } from "@/lib/dashboard-api";
import { weekdayName, type OpeningHoursDay } from "@/lib/opening-hours";
import { Section } from "../day/Section";
import { focusRing, secondaryButton } from "../workers/styles";
import { SaveBar, useReportDirty, useSave, type ReportDirty } from "./form";

// The same 24-hour, five-minute choice as "Drugo vreme" on the terminal.
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

// A closed day keeps its times, so switching it back on does not lose them.
type Row = { day: number; closed: boolean; from: string; to: string };

const toRows = (week: OpeningHoursDay[]): Row[] =>
  [...week]
    .sort((a, b) => a.day - b.day)
    .map((d) => ({ day: d.day, closed: !d.opensAt, from: d.opensAt ?? "08:00", to: d.closesAt ?? "18:00" }));

const toWeek = (rows: Row[]): OpeningHoursDay[] =>
  rows.map((r) => ({ day: r.day, opensAt: r.closed ? null : r.from, closesAt: r.closed ? null : r.to }));

const selectClass = `min-h-11 w-15 rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-1.5 font-mono text-base text-[var(--wb-fg)] ${focusRing}`;

function TimeSelect({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [hour, minute] = value.split(":");
  return (
    <span className="flex items-center gap-1">
      <select aria-label={`${label}, sat`} value={hour} onChange={(e) => onChange(`${e.target.value}:${minute}`)} className={selectClass}>
        {HOURS.map((h) => (
          <option key={h}>{h}</option>
        ))}
      </select>
      :
      <select aria-label={`${label}, minuti`} value={minute} onChange={(e) => onChange(`${hour}:${e.target.value}`)} className={selectClass}>
        {MINUTES.map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
    </span>
  );
}

interface Props {
  week: OpeningHoursDay[];
  onSaved: (week: OpeningHoursDay[]) => void;
  onDirty: ReportDirty;
}

export function HoursSection({ week, onSaved, onDirty }: Props) {
  const stored = toRows(week);
  const [typed, setTyped] = useState<Row[] | null>(null);
  const rows = typed ?? stored;
  const saving = useSave();
  const dirty = typed !== null && JSON.stringify(toWeek(typed)) !== JSON.stringify(toWeek(stored));
  useReportDirty(onDirty, "hours", dirty);

  function change(next: Row[]) {
    setTyped(next);
    saving.edited();
  }

  const update = (day: number, patch: Partial<Row>) => change(rows.map((r) => (r.day === day ? { ...r, ...patch } : r)));

  // Monday to Friday take Monday's row.
  const applyToWorkdays = () =>
    change(rows.map((r) => (r.day <= 5 ? { ...rows[0], day: r.day } : r)));

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const wrong = rows.find((r) => !r.closed && r.from >= r.to);
    if (wrong) return saving.fail(`${weekdayName(wrong.day)}: početak mora biti pre kraja.`);
    const sent = typed;
    saving.run(async () => {
      onSaved(await saveOpeningHours(toWeek(rows)));
      setTyped((current) => (current === sent ? null : current));
    });
  }

  return (
    <Section title="Radno vreme">
      <form onSubmit={handleSubmit} noValidate className="space-y-3">
        <p className="text-sm text-[var(--wb-muted)]">
          Već zakazani termini ostaju i kada promenite radno vreme.
        </p>

        <ul className="divide-y divide-[var(--wb-border)]">
          {rows.map((row) => (
            <li key={row.day}>
              <fieldset className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <legend className="sr-only">{weekdayName(row.day)}</legend>
                <span aria-hidden className="w-28 font-medium">
                  {weekdayName(row.day)}
                </span>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={row.closed}
                    onChange={(e) => update(row.day, { closed: e.target.checked })}
                    className="size-5 accent-[var(--wb-accent)]"
                  />
                  Zatvoreno
                </label>
                {!row.closed && (
                  <span className="flex w-full flex-wrap items-center gap-1.5 text-sm">
                    od
                    <TimeSelect label="Od" value={row.from} onChange={(from) => update(row.day, { from })} />
                    do
                    <TimeSelect label="Do" value={row.to} onChange={(to) => update(row.day, { to })} />
                  </span>
                )}
              </fieldset>
            </li>
          ))}
        </ul>

        <div className="space-y-1">
          <button type="button" className={secondaryButton} onClick={applyToWorkdays}>
            Primeni na sve radne dane
          </button>
          <p className="text-sm text-[var(--wb-muted)]">Vreme od ponedeljka se prepisuje na utorak, sredu, četvrtak i petak.</p>
        </div>

        <SaveBar save={saving} dirty={dirty} />
      </form>
    </Section>
  );
}
