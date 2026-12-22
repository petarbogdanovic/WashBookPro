"use client";

import { useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api";
import { createWorker, setWorkerPin, updateWorker, type WorkerItem } from "@/lib/dashboard-api";
import { dangerButton, focusRing, primaryButton, secondaryButton } from "./styles";

export type WorkerDialogState =
  | { type: "add" }
  | { type: "rename" | "pin" | "disable"; worker: WorkerItem };

// What an action changed; a new worker carries every field.
export type WorkerChange = Partial<WorkerItem> & { id: string };

// Only 400 and 409 carry a message meant for the user; 401 and 403 have no body.
export function errorMessage(err: unknown) {
  if (err instanceof ApiError && (err.status === 400 || err.status === 409)) return err.message;
  if (err instanceof ApiError && err.status === 404) return "Radnik više ne postoji. Osvežite stranicu.";
  return "Čuvanje nije uspelo. Pokušajte ponovo.";
}

const titles = { add: "Novi radnik", rename: "Preimenuj radnika", pin: "Novi PIN", disable: "Isključi radnika" };

const inputClass = `min-h-11 w-full rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] px-3 text-base text-[var(--wb-fg)] ${focusRing}`;

interface Props {
  dialog: WorkerDialogState;
  onClose: () => void;
  onSaved: (change: WorkerChange, message: string) => void;
}

// Mounted only while open, so a typed PIN is dropped as soon as the dialog closes.
export function WorkerDialog({ dialog, onClose, onSaved }: Props) {
  const [name, setName] = useState(dialog.type === "rename" ? dialog.worker.name : "");
  const [pin, setPin] = useState("");
  const [pinRepeat, setPinRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // State updates too late to stop a second click; the ref does not.
  const inFlight = useRef(false);

  const hasName = dialog.type === "add" || dialog.type === "rename";
  const hasPin = dialog.type === "add" || dialog.type === "pin";

  function validate() {
    if (hasName && !name.trim()) return "Unesite ime radnika.";
    if (hasPin && !/^\d{4}$/.test(pin)) return "PIN mora imati tačno 4 cifre.";
    if (hasPin && pin !== pinRepeat) return "PIN-ovi se ne poklapaju.";
    return null;
  }

  async function send(): Promise<[WorkerChange, string]> {
    switch (dialog.type) {
      case "add": {
        const worker = await createWorker(name.trim(), pin);
        return [worker, `Radnik ${worker.name} je dodat.`];
      }
      case "rename": {
        const worker = await updateWorker(dialog.worker.id, { name: name.trim() });
        return [{ id: worker.id, name: worker.name }, "Ime je sačuvano."];
      }
      case "pin":
        await setWorkerPin(dialog.worker.id, pin);
        return [{ id: dialog.worker.id, isLocked: false }, `PIN za radnika ${dialog.worker.name} je sačuvan.`];
      case "disable": {
        const worker = await updateWorker(dialog.worker.id, { isActive: false });
        return [{ id: worker.id, isActive: false }, `Radnik ${worker.name} je isključen.`];
      }
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const invalid = validate();
    setError(invalid);
    if (invalid) return;

    inFlight.current = true;
    setSaving(true);
    try {
      onSaved(...(await send()));
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
      inFlight.current = false;
    }
  }

  // A password field the browser does not offer to save: "one-time-code".
  const pinField = (id: string, label: string, value: string, onChange: (v: string) => void) => (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="one-time-code"
        data-1p-ignore
        data-lpignore="true"
        maxLength={4}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
        className={`${inputClass} font-mono tracking-[0.5em]`}
      />
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !inFlight.current && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl bg-[var(--wb-bg)] text-[var(--wb-fg)]"
      >
        <DialogHeader>
          <DialogTitle className="text-lg leading-snug break-words">
            {titles[dialog.type]}
            {dialog.type !== "add" && `: ${dialog.worker.name}`}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {dialog.type === "disable" && (
            <p>
              Radnik više neće moći da se prijavi PIN-om na terminalu. Ranija pranja ostaju zabeležena pod
              imenom {dialog.worker.name}.
            </p>
          )}
          {hasName && (
            <div className="space-y-1">
              <label htmlFor="worker-name" className="text-sm font-medium">
                Ime
              </label>
              <input
                id="worker-name"
                value={name}
                maxLength={60}
                autoComplete="off"
                onChange={(e) => setName(e.target.value)}
                className={inputClass}
              />
            </div>
          )}
          {hasPin && pinField("worker-pin", "PIN (4 cifre)", pin, setPin)}
          {hasPin && pinField("worker-pin-repeat", "Ponovite PIN", pinRepeat, setPinRepeat)}

          {error && (
            <p role="alert" className="text-sm text-[var(--wb-danger)]">
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className={secondaryButton} disabled={saving} onClick={onClose}>
              Otkaži
            </button>
            <button type="submit" className={dialog.type === "disable" ? dangerButton : primaryButton} disabled={saving}>
              {saving ? "Čuvanje…" : dialog.type === "disable" ? "Isključi" : "Sačuvaj"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
