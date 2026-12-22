"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getAccessToken, getRole, getTenantSlug, signOut } from "@/lib/auth";
import {
  CalendarDays,
  LayoutDashboard,
  LogOut,
  Users,
  WashingMachine,
  Wrench,
} from "lucide-react";

const navItems = [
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
];

export function DashboardSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const [tenantSlug, setTenantSlug] = useState<string | null>(null);

  useEffect(() => {
    const role = getRole();
    if (role !== "Owner") {
      router.replace("/login");
      return;
    }
    setTenantSlug(getTenantSlug());
  }, [router]);

  async function handleLogout() {
    await signOut();
    router.push("/login");
  }

  // Below md the sidebar becomes a top bar, so a phone gets the full width.
  return (
    <aside className="flex flex-col border-b border-[var(--wb-border)] bg-[var(--wb-surface)] md:w-56 md:shrink-0 md:border-r md:border-b-0">
      {/* Logo / naziv */}
      <div className="border-b border-[var(--wb-border)] px-4 py-3 md:py-5">
        <p className="font-mono text-xs font-medium uppercase tracking-wider text-[var(--wb-muted)]">
          Autopraonica
        </p>
        <p className="mt-0.5 truncate text-sm font-semibold text-[var(--wb-fg)]">
          {tenantSlug ?? "—"}
        </p>
      </div>

      {/* Navigacija */}
      <nav className="flex flex-wrap gap-1 px-2 py-2 md:flex-1 md:flex-col md:flex-nowrap md:py-4">
        {navItems.map(({ label, href, icon: Icon }) => {
          const active = pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={`flex min-h-11 items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors md:gap-3 ${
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
          className="flex min-h-11 items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-[var(--wb-muted)] transition-colors hover:bg-[var(--wb-surface-muted)] hover:text-[var(--wb-fg)] md:mt-auto md:gap-3"
        >
          <LogOut className="h-4 w-4 shrink-0" />
          Odjavi se
        </button>
      </nav>
    </aside>
  );
}
