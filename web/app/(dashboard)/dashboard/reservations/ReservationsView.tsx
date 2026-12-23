"use client";

import { useEffect, useState } from "react";
import { LoadError } from "@/components/dashboard/LoadError";
import { BayItem, getDashboardBays, getDashboardReservations, ReservationItem } from "@/lib/dashboard-api";
import { belgradeDateString, formatDateSr, shiftBelgradeDate } from "@/lib/date-format";
import { ReservationTable } from "./ReservationTable";
import { ReservationCalendar } from "./ReservationCalendar";

export function ReservationsView() {
  const [tab, setTab] = useState<"list" | "calendar">("list");
  const [date, setDate] = useState<Date>(new Date());
  const [attempt, setAttempt] = useState(0);
  // Keyed by the question asked, so neither a failure nor a late answer for
  // another day ever shows as this day.
  const [answer, setAnswer] = useState<{ key: string; data: { reservations: ReservationItem[]; bays: BayItem[] } | null }>();
  const day = belgradeDateString(date);
  const key = `${day}|${attempt}`;

  useEffect(() => {
    let ignore = false;
    Promise.all([getDashboardReservations(day), getDashboardBays()]).then(
      ([reservations, bays]) => !ignore && setAnswer({ key, data: { reservations, bays } }),
      () => !ignore && setAnswer({ key, data: null }),
    );
    return () => {
      ignore = true;
    };
  }, [day, key]);

  const current = answer?.key === key ? answer : null;

  function prevDay() {
    setDate((d) => shiftBelgradeDate(d, -1));
  }

  function nextDay() {
    setDate((d) => shiftBelgradeDate(d, 1));
  }

  function today() {
    setDate(new Date());
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-gray-900">Rezervacije</h1>
        <div className="flex gap-2">
          <button
            onClick={() => setTab("list")}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              tab === "list"
                ? "bg-blue-600 text-white"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
          >
            Lista
          </button>
          <button
            onClick={() => setTab("calendar")}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              tab === "calendar"
                ? "bg-blue-600 text-white"
                : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
            }`}
          >
            Kalendar
          </button>
        </div>
      </div>

      {/* Date navigation */}
      <div className="flex items-center gap-3">
        <button
          onClick={prevDay}
          className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm hover:bg-gray-50"
        >
          ←
        </button>
        <button
          onClick={today}
          className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm hover:bg-gray-50"
        >
          Danas
        </button>
        <span className="text-sm font-medium text-gray-700">
          {formatDateSr(date, { weekday: true, timeZone: "Europe/Belgrade" })}
        </span>
        <button
          onClick={nextDay}
          className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm hover:bg-gray-50"
        >
          →
        </button>
      </div>

      {/* Content */}
      {!current ? (
        <div className="text-sm text-gray-400">Učitavanje...</div>
      ) : !current.data ? (
        <LoadError message="Greška pri učitavanju rezervacija. Pokušajte ponovo." onRetry={() => setAttempt((n) => n + 1)} />
      ) : tab === "list" ? (
        <ReservationTable reservations={current.data.reservations} />
      ) : (
        <ReservationCalendar reservations={current.data.reservations} bays={current.data.bays} />
      )}
    </div>
  );
}