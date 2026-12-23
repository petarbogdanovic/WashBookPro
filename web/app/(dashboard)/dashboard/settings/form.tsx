"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { focusRing, primaryButton } from "../workers/styles";

export const inputClass = `min-h-11 w-full rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 text-base text-[var(--wb-fg)] ${focusRing}`;

// Lets the page warn before unsaved input is left behind.
export type ReportDirty = (section: string, dirty: boolean) => void;

export function useReportDirty(report: ReportDirty, section: string, dirty: boolean) {
  useEffect(() => {
    report(section, dirty);
    return () => report(section, false);
  }, [report, section, dirty]);
}

function saveErrorMessage(err: unknown) {
  if (err instanceof ApiError && err.status === 400) return err.message;
  if (err instanceof ApiError && err.status === 413) return "Slika je prevelika. Najviše 200 KB.";
  return "Čuvanje nije uspelo. Pokušajte ponovo.";
}

// One section's save: a second tap while it is on its way does nothing.
export function useSave() {
  const [state, setState] = useState<{ saving: boolean; saved: boolean; error: string | null }>({
    saving: false,
    saved: false,
    error: null,
  });
  const inFlight = useRef(false);

  return {
    ...state,
    edited: () => setState((s) => ({ ...s, saved: false, error: null })),
    fail: (error: string) => setState((s) => ({ ...s, saved: false, error })),
    async run(action: () => Promise<void>) {
      if (inFlight.current) return;
      inFlight.current = true;
      setState({ saving: true, saved: false, error: null });
      try {
        await action();
        setState({ saving: false, saved: true, error: null });
      } catch (err) {
        setState({ saving: false, saved: false, error: saveErrorMessage(err) });
      } finally {
        inFlight.current = false;
      }
    },
  };
}

export function SaveBar({ save, dirty }: { save: ReturnType<typeof useSave>; dirty: boolean }) {
  return (
    <div className="space-y-2">
      {save.error && (
        <p role="alert" className="text-sm text-[var(--wb-danger)]">
          {save.error}
        </p>
      )}
      <p role="status" className="text-sm text-[var(--wb-success)] empty:hidden">
        {save.saved && !dirty ? "Sačuvano." : null}
      </p>
      {dirty && <p className="text-sm font-medium text-[var(--wb-warning)]">Izmene nisu sačuvane.</p>}
      <button type="submit" className={`${primaryButton} w-full sm:w-auto`} disabled={save.saving}>
        {save.saving ? "Čuvanje…" : "Sačuvaj"}
      </button>
    </div>
  );
}
