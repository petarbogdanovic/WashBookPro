"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createTerminalSession, type TerminalSession } from "@/lib/terminal-api";

const IDLE_MS = 2 * 60 * 1000;

// The worker who entered a PIN (ADR-032). The token lives only in this state:
// it is never stored, and it is dropped after 2 minutes without a touch.
export function useWorkerSession(onIdle: () => void) {
  const [session, setSession] = useState<TerminalSession | null>(null);
  // A sign-out while the PIN is being checked must also discard the late token.
  const generation = useRef(0);
  const idle = useRef(onIdle);

  useEffect(() => {
    idle.current = onIdle;
  });

  const signOut = useCallback(() => {
    generation.current++;
    setSession(null);
  }, []);

  const signIn = useCallback(async (workerId: string, pin: string) => {
    const started = ++generation.current;
    const next = await createTerminalSession(workerId, pin);
    if (started !== generation.current) return null;
    setSession(next);
    return next;
  }, []);

  useEffect(() => {
    let last = Date.now();
    const check = () => {
      if (Date.now() - last < IDLE_MS) return;
      last = Date.now();
      signOut();
      idle.current();
    };
    // Checked before the touch counts: a sleeping tablet throttles the timer,
    // and the first touch after it must not revive an old session.
    const touch = () => {
      check();
      last = Date.now();
    };
    const events = ["pointerdown", "keydown", "input"] as const;
    for (const event of events) window.addEventListener(event, touch, true);
    document.addEventListener("visibilitychange", check);
    const interval = setInterval(check, 1000);
    return () => {
      for (const event of events) window.removeEventListener(event, touch, true);
      document.removeEventListener("visibilitychange", check);
      clearInterval(interval);
    };
  }, [signOut]);

  return { session, signIn, signOut };
}
