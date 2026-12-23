"use client";

import { useState } from "react";
import { DayPicker } from "react-day-picker";
import { X } from "lucide-react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  formatDateSr,
  formatMonthYearSr,
  formatWeekdayShortSr,
  formatWeekdayLongSr,
  fromCalendarDate,
  toCalendarDate,
} from "@/lib/date-format";

interface Props {
  date: string;
  today: string;
  // Days before this one cannot be picked.
  min?: string;
  onPick: (date: string) => void;
  onClose: () => void;
}

// Names come from Intl through date-format, not from the date-fns sr-Latn locale.
const formatters = {
  formatCaption: formatMonthYearSr,
  formatWeekdayName: formatWeekdayShortSr,
};

const labels = {
  labelNext: () => "Sledeći mesec",
  labelPrevious: () => "Prethodni mesec",
  labelDayButton: (day: Date) => formatDateSr(day, { weekday: true }),
  labelGrid: formatMonthYearSr,
  labelWeekday: formatWeekdayLongSr,
};

const navButton =
  "flex size-14 items-center justify-center rounded-xl border border-[var(--wb-border-strong)] text-[var(--wb-fg)]";

// Each cell is 64px: a 56px button with 8px between neighbours.
const classNames = {
  months: "relative",
  nav: "absolute inset-x-1 top-0 flex h-14 items-center justify-between",
  button_previous: navButton,
  button_next: navButton,
  chevron: "size-6 fill-current",
  month_caption: "mb-2 flex h-14 items-center justify-center",
  caption_label: "text-xl font-semibold",
  month_grid: "border-collapse",
  weekdays: "flex",
  weekday: "w-16 pb-1 text-center font-mono text-base uppercase text-[var(--wb-muted)]",
  week: "flex",
  day: "group size-16 p-1",
  disabled: "opacity-30",
  day_button:
    "flex size-14 items-center justify-center rounded-xl text-lg font-medium group-data-[today=true]:border-2 group-data-[today=true]:border-[var(--wb-accent-text)] group-data-[today=true]:text-[var(--wb-accent-text)] group-data-[selected=true]:bg-[var(--wb-accent)] group-data-[selected=true]:text-[var(--wb-on-accent)] group-data-[today=true]:group-data-[selected=true]:text-[var(--wb-on-accent)]",
};

export default function CalendarDialog({ date, today, min, onPick, onClose }: Props) {
  const [month, setMonth] = useState(() => toCalendarDate(date));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] w-auto gap-4 overflow-y-auto rounded-3xl border border-[var(--wb-border)] bg-[var(--wb-surface)] p-4 text-base text-[var(--wb-fg)] sm:max-w-none"
      >
        <div className="flex items-center justify-between gap-4 px-1">
          <DialogTitle className="text-xl font-semibold">Izaberite datum</DialogTitle>
          <DialogClose aria-label="Zatvori" className={navButton}>
            <X className="size-7" />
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
          disabled={min ? { before: toCalendarDate(min) } : undefined}
          onSelect={(day) => onPick(fromCalendarDate(day))}
          classNames={classNames}
          formatters={formatters}
          labels={labels}
        />
      </DialogContent>
    </Dialog>
  );
}
