"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, Delete } from "lucide-react";
import type { TerminalWorker } from "@/lib/terminal-api";

export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}

export function WorkerCircles({ workers, onPick }: { workers: TerminalWorker[]; onPick: (w: TerminalWorker) => void }) {
  if (workers.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-[var(--wb-border-strong)] p-6 text-center text-lg text-[var(--wb-muted)]">
        Nema aktivnih radnika. Vlasnik ih dodaje na stranici „Radnici“.
      </p>
    );
  }
  return (
    <div role="group" aria-label="Radnici" className="grid grid-cols-3 gap-3">
      {workers.map((w) => (
        <button
          key={w.id}
          type="button"
          onClick={() => onPick(w)}
          className="flex min-h-32 min-w-0 flex-col items-center justify-start gap-2 rounded-2xl p-2"
        >
          <span
            aria-hidden="true"
            className="flex size-20 items-center justify-center rounded-full bg-[var(--wb-accent)] font-mono text-2xl font-semibold text-[var(--wb-on-accent)]"
          >
            {initials(w.name)}
          </span>
          <span className="max-w-full text-lg font-semibold break-words">{w.name}</span>
        </button>
      ))}
    </div>
  );
}

const secondsLeft = (until: number) => Math.max(0, Math.ceil((until - Date.now()) / 1000));

function LockCountdown({ until, onExpired }: { until: number; onExpired: () => void }) {
  const [seconds, setSeconds] = useState(() => secondsLeft(until));

  useEffect(() => {
    const interval = setInterval(() => {
      const left = secondsLeft(until);
      setSeconds(left);
      if (left === 0) onExpired();
    }, 500);
    return () => clearInterval(interval);
  }, [until, onExpired]);

  return (
    <p className="font-mono text-4xl font-semibold text-[var(--wb-danger)]" data-testid="lock-countdown">
      {/* A long lock in whole minutes: "59:12" could be read as hours. */}
      {seconds >= 600
        ? `još ${Math.ceil(seconds / 60)} min`
        : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}
    </p>
  );
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "delete"];
const key =
  "flex h-20 items-center justify-center rounded-xl border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] font-mono text-3xl font-semibold disabled:opacity-40";

interface PadProps {
  worker: TerminalWorker;
  prompt: string;
  message: string | null;
  lockedUntil: number | null;
  // The wait is a PIN lockout, which a new PIN lifts, and not a request limit.
  pinLocked: boolean;
  busy: boolean;
  onLockExpired: () => void;
  onBack: () => void;
  onSubmit: (pin: string) => Promise<void>;
}

// The PIN lives only in this component and is gone as soon as it is sent.
export function PinPad({ worker, prompt, message, lockedUntil, pinLocked, busy, onLockExpired, onBack, onSubmit }: PadProps) {
  const [pin, setPin] = useState("");
  const disabled = busy || lockedUntil !== null;

  async function press(digit: string) {
    if (pin.length >= 4) return;
    const next = pin + digit;
    setPin(next);
    if (next.length === 4) {
      await onSubmit(next);
      setPin("");
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          disabled={busy}
          className="flex h-16 shrink-0 items-center gap-1 rounded-xl border border-[var(--wb-border-strong)] pr-4 pl-2 text-lg font-semibold disabled:opacity-40"
        >
          <ChevronLeft className="size-7" />
          Radnici
        </button>
        <p className="min-w-0 flex-1 text-xl font-semibold break-words">{worker.name}</p>
      </div>

      <div className="min-h-14 text-center">
        {lockedUntil !== null ? null : message ? (
          <p role="alert" className="text-lg font-semibold text-[var(--wb-danger)]">
            {message}
          </p>
        ) : (
          <p className="text-lg text-[var(--wb-muted)]">{busy ? "Provera..." : prompt}</p>
        )}
      </div>

      <div role="img" aria-label={`Uneto cifara: ${pin.length}`} className="flex justify-center gap-5 py-1">
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className={`size-5 rounded-full border-2 border-[var(--wb-accent-text)] ${
              i < pin.length ? "bg-[var(--wb-accent-text)]" : ""
            }`}
          />
        ))}
      </div>

      {/* A lock is shown over the keypad, so nothing moves when it starts or ends. */}
      <div className="relative">
        <div className="grid grid-cols-3 gap-3">
          {KEYS.map((k) =>
            k === "" ? (
              <span key="empty" />
            ) : k === "delete" ? (
              <button
                key={k}
                type="button"
                aria-label="Obriši cifru"
                disabled={disabled}
                onClick={() => setPin((p) => p.slice(0, -1))}
                className={key}
              >
                <Delete className="size-8" />
              </button>
            ) : (
              <button key={k} type="button" disabled={disabled} onClick={() => press(k)} className={key}>
                {k}
              </button>
            ),
          )}
        </div>
        {lockedUntil !== null && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 rounded-xl border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] p-4 text-center">
            <p role="alert" className="text-xl font-semibold text-[var(--wb-danger)]">
              {pinLocked ? "Previše pogrešnih pokušaja. Sačekajte ili zatražite novi PIN od vlasnika." : message}
            </p>
            <LockCountdown key={lockedUntil} until={lockedUntil} onExpired={onLockExpired} />
            {/* The tablet does not hear of a new PIN, the server decides on the next try. */}
            {pinLocked && (
              <button
                type="button"
                onClick={onLockExpired}
                className="min-h-14 rounded-xl border border-[var(--wb-border-strong)] px-6 text-lg font-semibold"
              >
                Imam novi PIN
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
