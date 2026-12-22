"use client";

import type { TerminalWorker } from "@/lib/terminal-api";
import { PinPad, WorkerCircles } from "./PinPanel";
import type { PinSubmit } from "./usePinSubmit";

interface Props {
  flow: PinSubmit;
  workers: TerminalWorker[];
  title: string;
  // Says what the 4th digit does.
  prompt: string;
  // Shown above the circles.
  children?: React.ReactNode;
}

export default function WorkerStep({ flow, workers, title, prompt, children }: Props) {
  const { session, canRetry, picked, message, busy, lockedUntil } = flow;

  if (canRetry && session) {
    return (
      <div className="space-y-4">
        <p role="alert" className="text-xl font-semibold text-[var(--wb-danger)]">
          {message ?? "Slanje..."}
        </p>
        <p className="text-lg">{session.worker.name}</p>
        <button
          type="button"
          disabled={busy}
          onClick={flow.retry}
          className="min-h-20 w-full rounded-xl bg-[var(--wb-accent)] text-xl font-semibold text-[var(--wb-on-accent)] disabled:opacity-50"
        >
          {busy ? "Slanje..." : "Pokušaj ponovo"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={flow.toCircles}
          className="min-h-16 w-full rounded-xl border border-[var(--wb-border-strong)] text-lg font-semibold disabled:opacity-50"
        >
          Drugi radnik
        </button>
      </div>
    );
  }

  if (picked) {
    return (
      <PinPad
        key={picked.id}
        worker={picked}
        prompt={prompt}
        message={lockedUntil !== null ? "Previše pogrešnih pokušaja. Sačekajte pa pokušajte ponovo." : message}
        lockedUntil={lockedUntil}
        busy={busy}
        onLockExpired={flow.unlock}
        onBack={flow.toCircles}
        onSubmit={flow.submitPin}
      />
    );
  }

  return (
    <>
      <p className="mb-2 block font-mono text-base font-semibold uppercase tracking-widest text-[var(--wb-muted)]">
        {title}
      </p>
      {message && (
        <p role="alert" className="mb-3 text-lg font-semibold text-[var(--wb-danger)]">
          {message}
        </p>
      )}
      {children}
      <WorkerCircles workers={workers} onPick={flow.pick} />
    </>
  );
}
