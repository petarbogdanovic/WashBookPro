"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getAccessToken, getRole, getTenantSlug, signOut } from "@/lib/auth";
import {
  CalendarDays,
  ClipboardList,
  History,
  LayoutDashboard,
  LogOut,
  Moon,
  Settings,
  Sun,
  Users,
  WashingMachine,
  Wrench,
} from "lucide-react";
import { useStoredTheme } from "@/lib/theme";
import { confirmLeave } from "@/lib/unsaved";
import { DASHBOARD_THEME, themeToggleLabel } from "@/lib/theme-config";

const navItems = [
  {
    label: "Pregled dana",
    href: "/dashboard/day",
    icon: ClipboardList,
  },
  {
    label: "Rezervacije",
    href: "/dashboard/reservations",
    icon: CalendarDays,
  },
  {
    label: "Boksovi",
    href: "/dashboard/bays",
    icon: WashingMachine,
  },
  {
    label: "Statistike",
    href: "/dashboard/stats",
    icon: LayoutDashboard,
  },
  {
    label: "Usluge",
    href: "/dashboard/services",
    icon: Wrench,
  },
  {
    label: "Radnici",
    href: "/dashboard/workers",
    icon: Users,
  },
  {
    label: "Istorija promena",
    href: "/dashboard/audit",
    icon: History,
  },
  { label: "Podešavanja", href: "/dashboard/settings", icon: Settings },
];

// On a phone the items are a compact grid with the icon above the label, so the
// page content starts high on the screen.
const itemClass =
  "flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-center text-xs leading-tight font-medium transition-colors md:flex-row md:justify-start md:gap-3 md:px-3 md:py-2 md:text-left md:text-sm";

export function DashboardSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const [tenantSlug, setTenantSlug] = useState<string | null>(null);
  const { theme, toggleTheme } = useStoredTheme(DASHBOARD_THEME);

  useEffect(() => {
    const role = getRole();
    if (role !== "Owner") {
      router.replace("/login");
      return;
    }
    setTenantSlug(getTenantSlug());
  }, [router]);

  async function handleLogout() {
    if (!confirmLeave()) return;
    await signOut();
    router.push("/login");
  }

  // Below md the sidebar becomes a top bar, so a phone gets the full width.
  return (
    <aside className="flex flex-col border-b border-[var(--wb-border)] bg-[var(--wb-surface)] md:w-56 md:shrink-0 md:border-r md:border-b-0">
      {/* Logo / naziv */}
      {/* In the header, so it is in the phone's top bar without one more menu row. */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--wb-border)] px-4 py-3 md:py-5">
        <div className="min-w-0">
          <p className="font-mono text-xs font-medium uppercase tracking-wider text-[var(--wb-muted)]">
            Autopraonica
          </p>
          <p className="mt-0.5 truncate text-sm font-semibold text-[var(--wb-fg)]">
            {tenantSlug ?? "—"}
          </p>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={themeToggleLabel(theme)}
          className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-[var(--wb-border-strong)] text-[var(--wb-fg)] hover:bg-[var(--wb-surface-muted)]"
        >
          {theme === "dark" ? <Sun className="size-5" aria-hidden /> : <Moon className="size-5" aria-hidden />}
        </button>
      </div>

      {/* Navigacija */}
      <nav className="grid grid-cols-4 gap-1 px-2 py-2 md:flex md:flex-1 md:flex-col md:py-4">
        {navItems.map(({ label, href, icon: Icon }) => {
          const active = pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={`${itemClass} ${
                active
                  ? "bg-[var(--wb-accent)]/10 text-[var(--wb-accent-text)]"
                  : "text-[var(--wb-muted)] hover:bg-[var(--wb-surface-muted)] hover:text-[var(--wb-fg)]"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {label}
            </Link>
          );
        })}
        {/* Logout */}
        <button
          onClick={handleLogout}
          className={`${itemClass} text-[var(--wb-muted)] hover:bg-[var(--wb-surface-muted)] hover:text-[var(--wb-fg)] md:mt-auto`}
        >
          <LogOut className="h-4 w-4 shrink-0" />
          Odjavi se
        </button>
      </nav>
    </aside>
  );
}
