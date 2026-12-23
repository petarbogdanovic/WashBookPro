import { belgradeDateString, formatWeekdayLongSr, toCalendarDate } from "./date-format";

// Seven of these, day 1 (Monday) to 7; both times null means closed.
export type OpeningHoursDay = { day: number; opensAt: string | null; closesAt: string | null };

export const isoWeekday = (calendarDate: Date): number => calendarDate.getDay() || 7;

export const belgradeWeekday = (instant: Date): number => isoWeekday(toCalendarDate(belgradeDateString(instant)));

// 1 January 2024 was a Monday.
export function weekdayName(day: number): string {
  const name = formatWeekdayLongSr(new Date(2024, 0, day, 12));
  return name.charAt(0).toLocaleUpperCase("sr-Latn-RS") + name.slice(1);
}

export const hoursText = ({ opensAt, closesAt }: OpeningHoursDay): string =>
  opensAt && closesAt ? `${opensAt}–${closesAt}` : "Zatvoreno";
