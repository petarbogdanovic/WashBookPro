"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import type { Theme, ThemeConfig } from "./theme-config";

const listeners = new Set<() => void>();
// Used when storage is blocked: the toggle still works until reload.
const fallback = new Map<string, Theme>();

function readTheme(storageKey: string): Theme {
  try {
    return localStorage.getItem(storageKey) === "dark" ? "dark" : "light";
  } catch {
    return fallback.get(storageKey) ?? "light";
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useStoredTheme({ storageKey, attribute }: ThemeConfig) {
  const theme = useSyncExternalStore(subscribe, () => readTheme(storageKey), () => "light" as const);

  // Reads storage itself: during hydration `theme` is still the server value.
  // The attribute is removed on leave, so the rest of the app stays unthemed.
  useLayoutEffect(() => {
    document.documentElement.setAttribute(attribute, readTheme(storageKey));
    return () => document.documentElement.removeAttribute(attribute);
  }, [theme, storageKey, attribute]);

  function toggleTheme() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    fallback.set(storageKey, next);
    try {
      localStorage.setItem(storageKey, next);
    } catch {}
    listeners.forEach((listener) => listener());
  }

  return { theme, toggleTheme };
}
