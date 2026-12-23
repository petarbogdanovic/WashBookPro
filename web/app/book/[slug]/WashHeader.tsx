"use client";

import { useState } from "react";
import { ChevronDown, Clock, MapPin, Phone } from "lucide-react";
import { BrandBand } from "@/components/brand/BrandBand";
import { tenantLogoUrl, type TenantInfo } from "@/lib/booking-api";
import { belgradeWeekday, hoursText, weekdayName } from "@/lib/opening-hours";

const link =
  "inline-flex min-h-11 items-center gap-1.5 font-medium text-[var(--wb-accent)] underline-offset-2 hover:underline";

export const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;

// Rendered once for both layouts. Only the client renders it (the tenant is
// fetched there), so "today" is the reader's Belgrade day.
export function WashHeader({
  slug,
  tenant,
  heading = "h1",
  compact = false,
}: {
  slug: string;
  tenant: TenantInfo;
  heading?: "h1" | "p";
  // On a phone, only the logo and the name.
  compact?: boolean;
}) {
  const [weekOpen, setWeekOpen] = useState(false);
  const todayNumber = belgradeWeekday(new Date());
  const week = tenant.openingHours ?? [];
  const today = week.find((d) => d.day === todayNumber);
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    [tenant.name, tenant.address].filter(Boolean).join(", "),
  )}`;

  return (
    <header className="overflow-hidden rounded-2xl border border-[var(--wb-border)] bg-white">
      <BrandBand
        as={heading}
        name={tenant.name}
        color={tenant.brandColor}
        logoSrc={tenant.logoVersion ? tenantLogoUrl(slug, tenant.logoVersion) : null}
      />
      <div className={`px-4 py-1 text-sm text-[var(--wb-fg)] ${compact ? "max-lg:hidden" : ""}`}>
        {tenant.address && (
          <p className="flex flex-wrap items-center gap-x-3">
            <span className="min-w-0 break-words">{tenant.address}</span>
            <a href={mapUrl} target="_blank" rel="noopener noreferrer" className={link}>
              <MapPin className="size-4" aria-hidden />
              Otvori mapu
            </a>
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          {tenant.phone && (
            <a href={telHref(tenant.phone)} className={link}>
              <Phone className="size-4" aria-hidden />
              {tenant.phone}
            </a>
          )}
          {today && (
            <button type="button" aria-expanded={weekOpen} onClick={() => setWeekOpen((open) => !open)} className={link}>
              <Clock className="size-4" aria-hidden />
              {today.opensAt ? `Danas ${hoursText(today)}` : "Danas zatvoreno"}
              <ChevronDown className={`size-4 ${weekOpen ? "rotate-180" : ""}`} aria-hidden />
            </button>
          )}
        </div>
        {weekOpen && (
          <dl aria-label="Radno vreme" className="max-w-xs space-y-1 pb-2">
            {week.map((d) => (
              <div key={d.day} className={`flex justify-between gap-4 ${d.day === todayNumber ? "font-semibold" : ""}`}>
                <dt>{weekdayName(d.day)}</dt>
                <dd className="font-mono">{hoursText(d)}</dd>
              </div>
            ))}
          </dl>
        )}
        {tenant.phone && <p className="pb-2 text-[var(--wb-muted)]">Za otkazivanje termina pozovite perionicu.</p>}
      </div>
    </header>
  );
}
