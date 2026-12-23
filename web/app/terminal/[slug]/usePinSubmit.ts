"use client";

import { useCallback, useState } from "react";
import { ApiError } from "@/lib/api";
import type { TerminalSession, TerminalWorker, Wash } from "@/lib/terminal-api";
import { useWorkerSession } from "./useWorkerSession";

interface Options {
  // Identifies what would be sent: a retry is only for the unchanged request.
  requestKey: string;
  // Why it cannot be sent yet, or null.
  missing: () => string | null;
  send: (token: string) => Promise<Wash>;
  // Before every attempt, so the data is on the tablet whatever happens next.
  onAttempt: () => void;
  onSent: (wash: Wash, confirmedBy: TerminalWorker) => void;
  // The server said no. `unanswered`: an earlier attempt got no answer.
  onRefused?: (status: number, unanswered: boolean, message: string) => void;
  reload: () => void;
  // Opened again from what was saved: an earlier send may have reached the server.
  reopened: boolean;
}

// Worker circle, PIN, send. Shared by the wash entry and the charge panel.
export function usePinSubmit({ requestKey, missing, send, onAttempt, onSent, onRefused, reload, reopened }: Options) {
  const [picked, setPicked] = useState<TerminalWorker | null>(null);
  // Workers for whom the server asked to wait, with its own reason: a locked
  // worker and a request limit are both answered with 429, `locked` tells them apart.
  const [locks, setLocks] = useState<Record<string, { until: number; reason: string; locked: boolean }>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The request whose outcome is unknown, if the token may still retry it.
  const [retryKey, setRetryKey] = useState<string | null>(null);
  // Some attempt may have been saved although no answer arrived.
  const [unanswered, setUnanswered] = useState(false);

  const { session, signIn, signOut } = useWorkerSession(() => {
    if (picked) setMessage("Odjavljeni ste zbog mirovanja. Izaberite svoj krug.");
    setPicked(null);
    setRetryKey(null);
  });

  // The token is only for retrying the same request: a change drops it.
  function edited() {
    signOut();
    setRetryKey(null);
    setMessage(null);
  }

  function toCircles() {
    edited();
    setPicked(null);
  }

  function pick(worker: TerminalWorker) {
    const problem = missing();
    setMessage(problem);
    if (!problem) setPicked(worker);
  }

  async function attempt(current: TerminalSession) {
    setBusy(true);
    setMessage(null);
    onAttempt();
    try {
      const wash = await send(current.token);
      signOut();
      onSent(wash, current.worker);
      return;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 0 || status >= 500) {
        setUnanswered(true);
        setRetryKey(requestKey);
        setMessage("Nema veze sa serverom. Podaci su sačuvani.");
      } else {
        signOut();
        setRetryKey(null);
        if (status === 401) {
          setMessage("Prijava je istekla. Unesite PIN ponovo.");
        } else {
          setMessage((err as ApiError).message);
          setPicked(null);
          onRefused?.(status, unanswered, (err as ApiError).message);
          if (status === 403 || status === 404) reload();
        }
      }
    }
    setBusy(false);
  }

  async function submitPin(pin: string) {
    if (!picked) return;
    const problem = missing();
    if (problem) {
      setMessage(problem);
      return;
    }
    setBusy(true);
    setMessage(null);
    onAttempt();
    let next: TerminalSession | null = null;
    try {
      next = await signIn(picked.id, pin);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const body = err instanceof ApiError ? err.data : undefined;
      if (status === 403 && typeof body?.attemptsLeft === "number") {
        setMessage(`${(err as ApiError).message} Preostalo pokušaja: ${body.attemptsLeft}.`);
      } else if (status === 429 && typeof body?.retryAfterSeconds === "number") {
        const until = Date.now() + body.retryAfterSeconds * 1000;
        const next = { until, reason: (err as ApiError).message, locked: body.locked === true };
        setLocks((current) => ({ ...current, [picked.id]: next }));
      } else if (status === 0 || status >= 500) {
        setMessage(
          unanswered
            ? "Prethodno slanje je možda zapisano. Proverite karticu."
            : reopened
              ? "Nema veze sa serverom. Unesite PIN ponovo."
              : "Nije poslato: nema veze sa serverom. Unesite PIN ponovo.",
        );
      } else {
        setMessage((err as ApiError).message);
        if (status === 404) {
          setPicked(null);
          reload();
        }
      }
    }
    if (next) await attempt(next);
    else setBusy(false);
  }

  const lock = picked ? locks[picked.id] : undefined;
  const unlock = useCallback(() => {
    if (!picked) return;
    setLocks((current) => {
      const rest = { ...current };
      delete rest[picked.id];
      return rest;
    });
  }, [picked]);

  return {
    session,
    canRetry: session !== null && retryKey === requestKey,
    picked,
    message,
    busy,
    lockedUntil: lock?.until ?? null,
    lockReason: lock?.reason ?? null,
    pinLocked: lock?.locked ?? false,
    unanswered,
    edited,
    toCircles,
    pick,
    retry: () => session && attempt(session),
    submitPin,
    unlock,
  };
}

export type PinSubmit = ReturnType<typeof usePinSubmit>;
