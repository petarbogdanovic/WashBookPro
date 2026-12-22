"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { THEME_ATTRIBUTE, THEME_STORAGE_KEY, type TerminalTheme } from "./themeConfig";

const listeners = new Set<() => void>();
// Used when storage is blocked: the toggle still works until reload.
let fallback: TerminalTheme = "light";

function readTheme(): TerminalTheme {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return fallback;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTerminalTheme() {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "light" as const);

  // Reads storage itself: during hydration `theme` is still the server value.
  // The attribute is removed on leave, so the rest of the app stays unthemed.
  useLayoutEffect(() => {
    document.documentElement.setAttribute(THEME_ATTRIBUTE, readTheme());
    return () => document.documentElement.removeAttribute(THEME_ATTRIBUTE);
  }, [theme]);

  function toggleTheme() {
    fallback = theme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, fallback);
    } catch {}
    listeners.forEach((listener) => listener());
  }

  return { theme, toggleTheme };
}
