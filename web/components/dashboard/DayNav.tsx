"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DayPicker } from "react-day-picker";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  belgradeDateString,
  belgradeNoon,
  formatDateSr,
  formatMonthYearSr,
  formatWeekdayLongSr,
  formatWeekdayShortSr,
  fromCalendarDate,
  shiftBelgradeDate,
  toCalendarDate,
} from "@/lib/date-format";
import { secondaryButton } from "@/app/(dashboard)/dashboard/workers/styles";

// A page left open (a phone in a pocket) is looked at again.
function onReturn(callback: () => void) {
  const listener = () => document.visibilityState === "visible" && callback();
  window.addEventListener("focus", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("focus", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

// Coming back fires both events; they count as one.
export function useRefreshOnReturn(refresh: () => void) {
  const last = useRef(-Infinity);
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(
    () =>
      onReturn(() => {
        if (performance.now() - last.current < 1000) return;
        last.current = performance.now();
        latest.current();
      }),
    [],
  );
}

// The Belgrade day of the viewer; null on the server, where the page is built
// long before it is read. Looked up again on return, so the page does not stay on
// yesterday.
export function useToday(): string | null {
  return useSyncExternalStore(onReturn, () => belgradeDateString(new Date()), () => null);
}

const navButton =
  "flex size-11 items-center justify-center rounded-lg border border-[var(--wb-border-strong)] text-[var(--wb-fg)] disabled:opacity-30";

// The terminal calendar has 64 px cells and does not fit a phone; these are 44 px.
const classNames = {
  months: "relative",
  nav: "absolute inset-x-0 top-0 flex h-11 items-center justify-between",
  button_previous: navButton,
  button_next: navButton,
  chevron: "size-5 fill-current",
  month_caption: "mb-2 flex h-11 items-center justify-center",
  caption_label: "font-semibold",
  month_grid: "border-collapse",
  weekdays: "flex",
  weekday: "w-11 pb-1 text-center font-mono text-xs uppercase text-[var(--wb-muted)]",
  week: "flex",
  day: "group size-11 p-0",
  disabled: "opacity-30",
  day_button:
    "flex size-11 items-center justify-center rounded-lg text-sm font-medium group-data-[today=true]:border-2 group-data-[today=true]:border-[var(--wb-accent-text)] group-data-[selected=true]:bg-[var(--wb-accent)] group-data-[selected=true]:text-[var(--wb-on-accent)]",
};

const formatters = { formatCaption: formatMonthYearSr, formatWeekdayName: formatWeekdayShortSr };

const labels = {
  labelNext: () => "Sledeći mesec",
  labelPrevious: () => "Prethodni mesec",
  labelDayButton: (day: Date) => formatDateSr(day, { weekday: true }),
  labelGrid: formatMonthYearSr,
  labelWeekday: formatWeekdayLongSr,
};

function Calendar({ date, today, onPick, onClose }: Props & { onClose: () => void }) {
  const [month, setMonth] = useState(() => toCalendarDate(date));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] w-auto gap-3 overflow-y-auto rounded-2xl bg-[var(--wb-surface)] p-3 text-[var(--wb-fg)] sm:max-w-none"
      >
        <div className="flex items-center justify-between gap-4">
          <DialogTitle className="text-base font-semibold">Izaberite datum</DialogTitle>
          <DialogClose aria-label="Zatvori" className={navButton}>
            <X className="size-5" />
          </DialogClose>
        </div>
        <DayPicker
          mode="single"
          required
          weekStartsOn={1}
          fixedWeeks
          month={month}
          onMonthChange={setMonth}
          today={toCalendarDate(today)}
          selected={toCalendarDate(date)}
          disabled={{ after: toCalendarDate(today) }}
          onSelect={(day) => {
            onPick(fromCalendarDate(day));
            onClose();
          }}
          classNames={classNames}
          formatters={formatters}
          labels={labels}
        />
      </DialogContent>
    </Dialog>
  );
}

interface Props {
  date: string;
  today: string;
  onPick: (date: string) => void;
}

// Past days and today only: there is nothing to report about a future day.
export function DayNav({ date, today, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const step = (days: number) => onPick(belgradeDateString(shiftBelgradeDate(belgradeNoon(date), days)));

  return (
    <nav aria-label="Izbor dana" className="flex flex-wrap items-center gap-2">
      <button type="button" aria-label="Prethodni dan" className={secondaryButton} onClick={() => step(-1)}>
        <ChevronLeft className="size-5" aria-hidden />
      </button>
      <button
        type="button"
        aria-haspopup="dialog"
        className={`${secondaryButton} min-w-0 flex-1 px-2! sm:w-72 sm:flex-none`}
        onClick={() => setOpen(true)}
      >
        {formatDateSr(belgradeNoon(date), { weekday: true, timeZone: "Europe/Belgrade" })}
      </button>
      <button
        type="button"
        aria-label="Sledeći dan"
        className={secondaryButton}
        disabled={date >= today}
        onClick={() => step(1)}
      >
        <ChevronRight className="size-5" aria-hidden />
      </button>
      {date !== today && (
        <button type="button" className={secondaryButton} onClick={() => onPick(today)}>
          Danas
        </button>
      )}
      {open && <Calendar date={date} today={today} onPick={onPick} onClose={() => setOpen(false)} />}
    </nav>
  );
}
