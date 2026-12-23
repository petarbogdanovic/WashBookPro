"use client";

import { useCallback, useEffect, useState } from "react";
import {
  getBays,
  getServices,
  getWorkers,
  type BayOption,
  type ServiceOption,
  type TerminalWorker,
} from "@/lib/terminal-api";

interface EntryData {
  services: ServiceOption[];
  bays: BayOption[];
  workers: TerminalWorker[];
}

// The last loaded lists, in memory for the life of the page: they are used when
// loading fails, so data can still be entered without a connection.
const cache = new Map<string, EntryData>();

export const hasEntryData = (slug: string) => cache.has(slug);

export async function loadEntryData(slug: string): Promise<EntryData> {
  const [services, bays, workers] = await Promise.all([getServices(slug), getBays(slug), getWorkers()]);
  const data = { services, bays, workers };
  cache.set(slug, data);
  return data;
}

export function useEntryData(slug: string) {
  const [data, setData] = useState<EntryData | null>(() => cache.get(slug) ?? null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    setFailed(false);
    try {
      setData(await loadEntryData(slug));
    } catch {
      setFailed(true);
    }
  }, [slug]);

  useEffect(() => {
    const first = setTimeout(reload, 0);
    return () => clearTimeout(first);
  }, [reload]);

  return { data, failed: failed && data === null, reload };
}
