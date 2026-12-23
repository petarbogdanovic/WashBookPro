import { useEffect, useState } from "react";
import { getAvailability, type Timeslot } from "@/lib/booking-api";

// The free times of one service on one day. An answer counts only for the
// choice it was asked for, so an old list is never shown under a new one.
export function useFreeSlots(slug: string, serviceId: string, date: string) {
  const [attempt, setAttempt] = useState(0);
  const key = `${serviceId}|${date}|${attempt}`;
  // `slots` is null when the request failed.
  const [result, setResult] = useState<{ key: string; slots: Timeslot[] | null } | null>(null);

  useEffect(() => {
    if (!serviceId) return;
    let current = true;
    getAvailability(slug, date, serviceId)
      .then((slots) => current && setResult({ key, slots }))
      .catch(() => current && setResult({ key, slots: null }));
    return () => {
      current = false;
    };
  }, [slug, serviceId, date, key]);

  const answer = result?.key === key ? result : null;
  return {
    slots: answer?.slots ?? null,
    failed: answer !== null && answer.slots === null,
    reload: () => setAttempt((n) => n + 1),
  };
}
