import { belgradeDateString, formatDateSr, formatTimeSr } from "@/lib/date-format";

// The time, with the date in front when the instant is not on the shown day.
export function formatWhen(iso: string, date: string): string {
  const instant = new Date(iso);
  return belgradeDateString(instant) === date
    ? formatTimeSr(iso)
    : `${formatDateSr(instant, { timeZone: "Europe/Belgrade" })} ${formatTimeSr(iso)}`;
}
