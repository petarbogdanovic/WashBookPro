// Shared by the server-rendered script and the client hook.
export type Theme = "light" | "dark";

export type ThemeConfig = { storageKey: string; attribute: string };

// Stored separately: the shared tablet and the owner's own device belong to
// different people.
export const TERMINAL_THEME: ThemeConfig = {
  storageKey: "washbook_terminal_theme",
  attribute: "data-terminal-theme",
};

export const DASHBOARD_THEME: ThemeConfig = {
  storageKey: "washbook_dashboard_theme",
  attribute: "data-dashboard-theme",
};

export const themeToggleLabel = (theme: Theme) => (theme === "dark" ? "Uključi svetlu temu" : "Uključi tamnu temu");
