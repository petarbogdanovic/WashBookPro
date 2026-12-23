"use client";

import { ChevronLeft, ChevronRight, Moon, Sun } from "lucide-react";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { tenantLogoUrl, type TenantInfo } from "@/lib/booking-api";
import { brandColorOrNull } from "@/lib/brand";
import { belgradeNoon, formatDateSr } from "@/lib/date-format";
import { useTerminalTheme } from "./theme";

interface Props {
  slug: string;
  // Null until loaded, and when that failed.
  wash: TenantInfo | null;
  date: string | null;
  today: string | null;
  onStep: (days: number) => void;
  onToday: () => void;
  onOpenCalendar: () => void;
  onNewWash: () => void;
  onNewReservation: () => void;
  onLogout: () => void;
}

const button =
  "flex h-14 min-w-14 items-center justify-center rounded-xl border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] text-lg font-semibold";

export default function TerminalHeader({ slug, wash, date, today, onStep, onToday, onOpenCalendar, onNewWash, onNewReservation, onLogout }: Props) {
  const { theme, toggleTheme } = useTerminalTheme();
  const isToday = date === today;
  const isPast = !date || !today || date < today;
  const color = brandColorOrNull(wash?.brandColor);

  return (
    // The color is a shadow, so it takes no room and nothing moves.
    <header
      style={color ? { boxShadow: `inset 0 4px 0 ${color}` } : undefined}
      className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-[var(--wb-border)] bg-[var(--wb-surface)] px-6 py-4"
    >
      {/* About the width of the word it replaces, growing only into free space. */}
      <div className="order-1 flex min-w-0 grow basis-26 items-center gap-2">
        {wash?.logoVersion && (
          <BrandLogo src={tenantLogoUrl(slug, wash.logoVersion)} name={wash.name} className="size-10" />
        )}
        {wash ? (
          <h1 title={wash.name} className="line-clamp-2 min-w-0 text-sm leading-tight font-bold break-words">
            {wash.name}
          </h1>
        ) : (
          <h1 className="text-2xl font-bold tracking-tight">Terminal</h1>
        )}
      </div>

      {/* Second row on narrow screens. "Odjavi se" is the farthest from the arrows. */}
      <div className="order-3 flex w-full items-center gap-3 min-[1220px]:order-2 min-[1220px]:ml-auto min-[1220px]:w-auto">
        <button onClick={onLogout} className={`${button} px-4`}>
          Odjavi se
        </button>
        <button
          onClick={toggleTheme}
          aria-label={theme === "dark" ? "Uključi svetlu temu" : "Uključi tamnu temu"}
          className={button}
        >
          {theme === "dark" ? <Sun className="size-7" /> : <Moon className="size-7" />}
        </button>
        <button onClick={onNewReservation} className={`${button} whitespace-nowrap px-4 ${isPast ? "invisible" : ""}`}>
          Zakaži termin
        </button>
        <button
          onClick={onNewWash}
          className={`h-14 whitespace-nowrap rounded-xl bg-[var(--wb-accent)] px-5 text-lg font-semibold text-[var(--wb-on-accent)] ${
            isToday && date ? "" : "invisible"
          }`}
        >
          + Novo pranje
        </button>
      </div>

      {/* Hidden buttons keep their space, so the arrows never move under a finger. */}
      <nav aria-label="Izbor dana" className="order-2 ml-auto flex items-center gap-2 min-[1220px]:order-3 min-[1220px]:ml-0">
        <button onClick={onToday} className={`${button} px-4 ${isToday ? "invisible" : ""}`}>
          Danas
        </button>
        <button onClick={() => onStep(-1)} aria-label="Prethodni dan" className={button}>
          <ChevronLeft className="size-8" />
        </button>
        <button onClick={onOpenCalendar} disabled={!date} aria-haspopup="dialog" className={`${button} w-80`}>
          {date && formatDateSr(belgradeNoon(date), { weekday: true, timeZone: "Europe/Belgrade" })}
        </button>
        <button onClick={() => onStep(1)} aria-label="Sledeći dan" className={button}>
          <ChevronRight className="size-8" />
        </button>
      </nav>
    </header>
  );
}
