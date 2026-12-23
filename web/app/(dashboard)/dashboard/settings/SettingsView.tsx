"use client";

import { useEffect, useRef, useState } from "react";
import { LoadError } from "@/components/dashboard/LoadError";
import {
  deleteTenantLogo,
  getOpeningHours,
  getTenantSettings,
  saveTenantSettings,
  uploadTenantLogo,
  type TenantSettings,
  type TenantSettingsInput,
} from "@/lib/dashboard-api";
import type { OpeningHoursDay } from "@/lib/opening-hours";
import { confirmLeave, hasUnsaved, setUnsaved } from "@/lib/unsaved";
import { secondaryButton } from "../workers/styles";
import { DataSection } from "./DataSection";
import { HoursSection } from "./HoursSection";
import { LookSection } from "./LookSection";
import { QrSection } from "./QrSection";

// Asks before unsaved input is lost: on reload and close, and on a link to another
// page (caught before the router sees the click). The sidebar asks on sign-out.
function useLeaveWarning() {
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (hasUnsaved()) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (!hasUnsaved() || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      if (link.pathname === window.location.pathname || confirmLeave()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("click", click, true);
    };
  }, []);
}

// Loaded once; each part has its own error, so one does not block the other.
function useLoaded<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let ignore = false;
    load().then(
      (value) => !ignore && setData(value),
      () => !ignore && setFailed(true),
    );
    return () => {
      ignore = true;
    };
  }, [load, attempt]);

  function retry() {
    setFailed(false);
    setAttempt((n) => n + 1);
  }

  return { data, setData, failed, retry };
}

export function SettingsView() {
  useLeaveWarning();
  const settings = useLoaded<TenantSettings>(getTenantSettings);
  const hours = useLoaded<OpeningHoursDay[]>(getOpeningHours);
  const { data, setData } = settings;

  // Two sections write the same object. Every write goes one after the other, so
  // that no older answer overwrites a newer one, and each save sends the other
  // section's fields as last saved.
  const latest = useRef<TenantSettings | null>(null);
  useEffect(() => {
    latest.current = data;
  }, [data]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  function apply(change: Partial<TenantSettings>) {
    latest.current = { ...latest.current!, ...change };
    setData(latest.current);
  }

  function queued(write: () => Promise<void>) {
    const run = queue.current.then(write);
    queue.current = run.catch(() => {});
    return run;
  }

  const save = (change: Partial<TenantSettingsInput>) =>
    queued(async () => {
      const { name, address, phone, brandColor } = { ...latest.current!, ...change };
      apply(await saveTenantSettings({ name, address, phone, brandColor }));
    });

  // Null removes the logo.
  const saveLogo = (file: File | null) =>
    queued(async () => {
      if (file) return apply({ logoVersion: (await uploadTenantLogo(file)).logoVersion });
      await deleteTenantLogo();
      apply({ logoVersion: null });
    });

  return (
    <div className="mx-auto max-w-2xl space-y-4 text-[var(--wb-fg)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Podešavanja</h1>
        {data && (
          <a href="#qr-kod" className={secondaryButton}>
            QR kod
          </a>
        )}
      </div>

      {data ? (
        <>
          <DataSection settings={data} save={save} onDirty={setUnsaved} />
          <LookSection settings={data} save={save} saveLogo={saveLogo} onDirty={setUnsaved} />
        </>
      ) : settings.failed ? (
        <LoadError message="Greška pri učitavanju podataka o perionici. Pokušajte ponovo." onRetry={settings.retry} />
      ) : (
        <p className="text-sm text-[var(--wb-muted)]">Učitavanje podataka…</p>
      )}

      {hours.data ? (
        <HoursSection week={hours.data} onSaved={hours.setData} onDirty={setUnsaved} />
      ) : hours.failed ? (
        <LoadError message="Greška pri učitavanju radnog vremena. Pokušajte ponovo." onRetry={hours.retry} />
      ) : (
        <p className="text-sm text-[var(--wb-muted)]">Učitavanje radnog vremena…</p>
      )}

      {data && <QrSection slug={data.slug} name={data.name} logoVersion={data.logoVersion} />}
    </div>
  );
}
