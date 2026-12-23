"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { getWorkers, updateWorker, type WorkerItem } from "@/lib/dashboard-api";
import { WorkerDialog, errorMessage, type WorkerChange, type WorkerDialogState } from "./WorkerDialog";
import { primaryButton, secondaryButton } from "./styles";

// Same order as the API: active first.
const sortWorkers = (workers: WorkerItem[]) =>
  [...workers].sort(
    (a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name, "sr-Latn"),
  );

function status(worker: WorkerItem) {
  if (!worker.isActive) return { label: "Isključen", className: "text-[var(--wb-muted)]" };
  if (worker.isLocked) return { label: "Zaključan", className: "text-[var(--wb-warning)]" };
  return { label: "Aktivan", className: "text-[var(--wb-success)]" };
}

export function WorkersView() {
  // null until the first successful load, so a failure never looks like an empty list.
  const [workers, setWorkers] = useState<WorkerItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<WorkerDialogState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [enablingId, setEnablingId] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    getWorkers().then(
      (data) => !ignore && setWorkers(data),
      () => !ignore && setLoadFailed(true),
    );
    return () => {
      ignore = true;
    };
  }, [attempt]);

  function retry() {
    setLoadFailed(false);
    setAttempt((n) => n + 1);
  }

  function openDialog(next: WorkerDialogState) {
    setNotice(null);
    setActionError(null);
    setDialog(next);
  }

  // Merges into the current row, so a late response cannot undo another change.
  function apply(change: WorkerChange, message: string) {
    setWorkers((prev) => {
      const list = prev ?? [];
      return sortWorkers(
        list.some((w) => w.id === change.id)
          ? list.map((w) => (w.id === change.id ? { ...w, ...change } : w))
          : [...list, change as WorkerItem], // a new worker arrives complete
      );
    });
    setNotice(message);
  }

  async function enable(worker: WorkerItem) {
    setNotice(null);
    setActionError(null);
    setEnablingId(worker.id);
    try {
      await updateWorker(worker.id, { isActive: true });
      apply({ id: worker.id, isActive: true }, `Radnik ${worker.name} je uključen.`);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setEnablingId(null);
    }
  }

  return (
    <div className="max-w-3xl space-y-4 text-[var(--wb-fg)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Radnici</h1>
        {workers && (
          <button type="button" className={primaryButton} onClick={() => openDialog({ type: "add" })}>
            <Plus className="h-4 w-4" aria-hidden />
            Dodaj radnika
          </button>
        )}
      </div>

      <p role="status" className="text-sm text-[var(--wb-success)] empty:hidden">
        {notice}
      </p>
      {actionError && (
        <p role="alert" className="text-sm text-[var(--wb-danger)]">
          {actionError}
        </p>
      )}

      {loadFailed ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-[var(--wb-danger)]">
            Greška pri učitavanju radnika. Pokušajte ponovo.
          </p>
          <button type="button" className={secondaryButton} onClick={retry}>
            Pokušaj ponovo
          </button>
        </div>
      ) : !workers ? (
        <p className="text-sm text-[var(--wb-muted)]">Učitavanje radnika…</p>
      ) : workers.length === 0 ? (
        <p className="rounded-xl border border-dashed border-[var(--wb-border-strong)] p-6 text-center text-sm text-[var(--wb-muted)]">
          Još nema radnika. Dodajte prvog da bi mogao da započne pranje na terminalu.
        </p>
      ) : (
        <ul
          aria-label="Radnici"
          className="divide-y divide-[var(--wb-border)] rounded-xl border border-[var(--wb-border)] bg-[var(--wb-surface)]"
        >
          {workers.map((worker) => {
            const { label, className } = status(worker);
            return (
              <li key={worker.id} className="space-y-3 p-4">
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 font-medium break-words">{worker.name}</span>
                  <span className={`shrink-0 font-mono text-xs uppercase tracking-wider ${className}`}>
                    {label}
                  </span>
                </div>
                {worker.isActive && worker.isLocked && (
                  <p className="text-sm text-[var(--wb-muted)]">
                    PIN je zaključan posle pogrešnih pokušaja. Novi PIN ga odmah otključava, inače se sam
                    otključava kada istekne vreme. Svako sledeće zaključavanje traje duže (5 min, 15 min,
                    1 h).
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={secondaryButton} onClick={() => openDialog({ type: "rename", worker })}>
                    Preimenuj
                  </button>
                  <button type="button" className={secondaryButton} onClick={() => openDialog({ type: "pin", worker })}>
                    Novi PIN
                  </button>
                  {worker.isActive ? (
                    <button type="button" className={secondaryButton} onClick={() => openDialog({ type: "disable", worker })}>
                      Isključi
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={secondaryButton}
                      disabled={enablingId !== null}
                      onClick={() => enable(worker)}
                    >
                      {enablingId === worker.id ? "Uključivanje…" : "Uključi"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {dialog && (
        <WorkerDialog
          dialog={dialog}
          onClose={() => setDialog(null)}
          onSaved={(change, message) => {
            apply(change, message);
            setDialog(null);
          }}
        />
      )}
    </div>
  );
}
