"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { getReservations, getWashes, type TerminalReservation, type Wash } from "@/lib/terminal-api";
import { ApiError } from "@/lib/api";
import { getAccessToken, getRefreshToken, logout } from "@/lib/auth";
import { belgradeDateString, belgradeNoon, shiftBelgradeDate } from "@/lib/date-format";

const POLL_MS = 30_000;
const CLOCK_MS = 5_000;

function subscribeClock(onTick: () => void) {
  const interval = setInterval(onTick, CLOCK_MS);
  // A sleeping tablet throttles timers; check again as soon as it wakes.
  document.addEventListener("visibilitychange", onTick);
  return () => {
    clearInterval(interval);
    document.removeEventListener("visibilitychange", onTick);
  };
}

// The one clock of the day view. To the minute: start times and midnight are whole
// minutes, and the view should not re-render on every tick.
const readNow = () => Math.floor(Date.now() / 60_000) * 60_000;

function subscribeNetwork(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export function useTerminalDay() {
  const router = useRouter();
  // null until mounted: the server's clock must not decide which day is "today".
  const now = useSyncExternalStore(subscribeClock, readNow, () => 0);
  const today = now ? belgradeDateString(new Date(now)) : null;
  const disconnected = useSyncExternalStore(
    subscribeNetwork,
    () => !navigator.onLine,
    () => false,
  );
  // The last load got no answer at all.
  const [unreachable, setUnreachable] = useState(false);
  // null means "follow today", so midnight moves the view along.
  const [selected, setSelected] = useState<string | null>(null);
  if (selected !== null && selected === today) setSelected(null);
  const date = selected ?? today;

  const [data, setData] = useState<{ date: string; items: TerminalReservation[]; washes: Wash[] } | null>(null);
  const [failedDate, setFailedDate] = useState<string | null>(null);

  const shownDate = useRef(date);
  const sent = useRef(0);
  const applied = useRef(0);

  const reload = useCallback(async () => {
    if (!date) return;
    // A missing access token alone is fine: apiFetch renews it.
    if (!getAccessToken() && !getRefreshToken()) {
      logout();
      router.replace("/login");
      return;
    }
    const request = ++sent.current;
    // Late answers for another day, or older than what is shown, are dropped.
    const stale = () => date !== shownDate.current || request < applied.current;
    try {
      // Both or nothing: a day with one list missing would look emptier than it is.
      const [items, washes] = await Promise.all([getReservations(date), getWashes(date)]);
      if (stale()) return;
      applied.current = request;
      setData({ date, items, washes });
      setUnreachable(false);
      setFailedDate(null);
    } catch (err) {
      if (stale()) return;
      setUnreachable(!(err instanceof ApiError) || err.status === 0);
      applied.current = request;
      setFailedDate(date);
    }
  }, [date, router]);

  useEffect(() => {
    shownDate.current = date;
    const first = setTimeout(reload, 0);
    const interval = setInterval(reload, POLL_MS);
    window.addEventListener("online", reload);
    return () => {
      window.removeEventListener("online", reload);
      clearTimeout(first);
      clearInterval(interval);
    };
  }, [date, reload]);

  function goTo(next: string) {
    setSelected(next === today ? null : next);
    setFailedDate(null);
  }

  return {
    today,
    now,
    offline: disconnected || unreachable,
    date,
    items: data !== null && data.date === date ? data.items : null,
    washes: data !== null && data.date === date ? data.washes : null,
    failed: failedDate !== null && failedDate === date,
    reload,
    retry() {
      setFailedDate(null);
      reload();
    },
    goTo,
    step(days: number) {
      if (date) goTo(belgradeDateString(shiftBelgradeDate(belgradeNoon(date), days)));
    },
  };
}
