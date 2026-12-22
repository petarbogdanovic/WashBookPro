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

export function useEntryData(slug: string) {
  const [data, setData] = useState<EntryData | null>(null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    setFailed(false);
    try {
      const [services, bays, workers] = await Promise.all([getServices(slug), getBays(slug), getWorkers()]);
      setData({ services, bays, workers });
    } catch {
      setFailed(true);
    }
  }, [slug]);

  useEffect(() => {
    const first = setTimeout(reload, 0);
    return () => clearTimeout(first);
  }, [reload]);

  return { data, failed, reload };
}
