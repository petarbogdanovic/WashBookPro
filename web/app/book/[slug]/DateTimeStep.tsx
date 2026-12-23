"use client";

import { DayPicker } from "react-day-picker";
import { Timeslot } from "@/lib/booking-api";
import { belgradeDateString, formatDateSr, formatTimeSr, shiftBelgradeDate, toCalendarDate } from "@/lib/date-format";
import { isoWeekday, type OpeningHoursDay } from "@/lib/opening-hours";
import { BookingAction, BookingState } from "./bookingReducer";

interface Props {
    state: BookingState;
    dispatch: (action: BookingAction) => void;
    slots: Timeslot[];
    loading: boolean;
    error: boolean;
    openingHours?: OpeningHoursDay[];
}

// The server refuses an online booking further ahead than this.
const MAX_DAYS_AHEAD = 60;

// Builds a YYYY-MM-DD string from local calendar components — not
// toISOString(), which is UTC and would roll a late-evening Belgrade date
// over to the next day.
export function toLocalDateString(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

export function parseLocalDateString(value: string): Date {
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d);
}

// Single source for Serbian date naming across the whole app: Intl, same as
// formatDateSr. react-day-picker's built-in sr-Latn locale pulls its strings
// from date-fns, a transitive dep whose Serbian output this project doesn't
// trust — so caption and weekday names are overridden here instead of
// passing a `locale` prop.
const dayPickerFormatters = {
    formatCaption: (month: Date) => month.toLocaleDateString("sr-Latn-RS", { month: "long", year: "numeric" }),
    formatWeekdayName: (weekday: Date) => weekday.toLocaleDateString("sr-Latn-RS", { weekday: "short" }),
};

// On a phone the calendar uses most of the card's padding, so that the arrows and
// days are at least 44px.
const dayPickerClassNames = {
    root: "text-[var(--wb-fg)] max-lg:-mx-4",
    months: "relative",
    month: "space-y-3",
    nav: "absolute inset-x-0 top-0 h-9 max-lg:h-11 flex items-center justify-between",
    button_previous:
        "p-1.5 max-lg:size-11 max-lg:flex max-lg:items-center max-lg:justify-center rounded-lg text-[var(--wb-fg)] hover:bg-[var(--wb-bg)] aria-disabled:opacity-30 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent transition-colors",
    button_next:
        "p-1.5 max-lg:size-11 max-lg:flex max-lg:items-center max-lg:justify-center rounded-lg text-[var(--wb-fg)] hover:bg-[var(--wb-bg)] aria-disabled:opacity-30 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent transition-colors",
    chevron: "fill-current w-4 h-4",
    month_caption: "h-9 max-lg:h-11 flex items-center justify-center",
    caption_label: "text-sm font-semibold text-[var(--wb-fg)]",
    month_grid: "w-full border-collapse mt-1",
    weekdays: "flex",
    weekday: "flex-1 text-center text-xs font-medium uppercase tracking-wide text-[var(--wb-muted)] pb-2",
    week: "flex w-full",
    day: "group flex-1 text-center p-0.5 max-lg:px-0",
    day_button:
        "w-9 h-9 max-lg:w-full max-lg:max-w-11 max-lg:h-11 mx-auto flex items-center justify-center rounded-full text-sm font-medium text-[var(--wb-fg)] transition-colors hover:bg-[var(--wb-accent)]/10 disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent group-data-[selected=true]:bg-[var(--wb-accent)] group-data-[selected=true]:text-white group-data-[selected=true]:hover:bg-[var(--wb-accent)] group-data-[today=true]:font-bold group-data-[today=true]:text-[var(--wb-accent)] group-data-[today=true]:group-data-[selected=true]:text-white",
};

// Gate D2: real step 2. Availability is fetched once by BookingFlow
// (useAvailability) and passed in, mirroring the D1 useServices pattern —
// both the desktop and mobile trees stay mounted at once.
export function DateTimeStep({ state, dispatch, slots, loading, error, openingHours }: Props) {
    const closed = new Set(openingHours?.filter((d) => !d.opensAt).map((d) => d.day));
    // Both ends are Belgrade calendar days, whatever zone the browser is in.
    const now = new Date();
    const today = toCalendarDate(belgradeDateString(now));
    const lastDay = toCalendarDate(belgradeDateString(shiftBelgradeDate(now, MAX_DAYS_AHEAD)));
    const selectedDate = state.date ? parseLocalDateString(state.date) : undefined;

    return (
        <div className="space-y-6">
            <h2 tabIndex={-1} className="text-xl font-bold text-[var(--wb-fg)] outline-none">
                Datum i vreme
            </h2>

            {state.slotTakenNotice && (
                <p className="rounded-xl border border-[var(--wb-danger)]/30 bg-[var(--wb-danger)]/10 px-4 py-3 text-sm text-[var(--wb-danger)]">
                    {state.slotTakenNotice}
                </p>
            )}

            <DayPicker
                mode="single"
                weekStartsOn={1}
                selected={selectedDate}
                onSelect={(date) => {
                    if (!date) return;
                    dispatch({ type: "SELECT_DATE", date: toLocalDateString(date) });
                }}
                today={today}
                endMonth={lastDay}
                disabled={[{ before: today }, { after: lastDay }, (date: Date) => closed.has(isoWeekday(date))]}
                classNames={dayPickerClassNames}
                formatters={dayPickerFormatters}
            />

            {state.date && (
                <div data-times className="space-y-3 scroll-my-3">
                    <p className="text-sm text-[var(--wb-muted)]">{formatDateSr(selectedDate!)}</p>

                    {loading && <p className="text-sm text-[var(--wb-muted)]">Učitavanje termina…</p>}
                    {error && (
                        <p className="text-sm text-[var(--wb-danger)]">Greška pri učitavanju termina. Pokušajte ponovo.</p>
                    )}
                    {!loading && !error && slots.length === 0 && (
                        <p className="text-sm text-[var(--wb-muted)]">Nema slobodnih termina za izabrani datum.</p>
                    )}
                    {!loading && !error && slots.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                            {slots.map((slot) => {
                                const selected =
                                    state.slot?.bayId === slot.bayId && state.slot?.startsAt === slot.startsAt;
                                return (
                                    <button
                                        key={`${slot.bayId}-${slot.startsAt}`}
                                        type="button"
                                        onClick={() =>
                                            dispatch({
                                                type: "SELECT_SLOT",
                                                bayId: slot.bayId,
                                                bayName: slot.bayName,
                                                startsAt: slot.startsAt,
                                                endsAt: slot.endsAt,
                                            })
                                        }
                                        className={[
                                            "rounded-xl border py-3 max-lg:min-h-11 text-sm font-semibold transition-colors",
                                            selected
                                                ? "border-[var(--wb-accent)] bg-[var(--wb-accent)]/10 text-[var(--wb-fg)]"
                                                : "border-[var(--wb-border)] bg-white text-[var(--wb-fg)] hover:border-[var(--wb-accent)]/40",
                                        ].join(" ")}
                                    >
                                        {formatTimeSr(slot.startsAt)}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            <div className="flex items-center gap-3 pt-2 max-lg:flex-col max-lg:items-stretch">
                <button
                    onClick={() => dispatch({ type: "BACK" })}
                    className="px-4 py-2.5 max-lg:min-h-11 rounded-xl text-sm font-semibold text-[var(--wb-fg)] border border-[var(--wb-border)] hover:border-[var(--wb-fg)]/30 transition-colors"
                >
                    ← Nazad
                </button>
            </div>
        </div>
    );
}
