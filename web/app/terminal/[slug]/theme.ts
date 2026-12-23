"use client";

import { useStoredTheme } from "@/lib/theme";
import { TERMINAL_THEME } from "@/lib/theme-config";

export const useTerminalTheme = () => useStoredTheme(TERMINAL_THEME);
