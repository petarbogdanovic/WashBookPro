"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { formatDateSr, formatTimeSr } from "@/lib/date-format";
import { useTenant } from "@/lib/useTenant";
import { telHref, WashHeader } from "../WashHeader";
import AddToCalendarButton from "./AddToCalendarButton";
import { parseBooking, readStoredBooking } from "./bookingStore";

const noSubscribe = () => () => {};

// The wash is read here: its current name, address and phone. The booking already
// succeeded, so a failed read only drops them.
export function SuccessView({ slug, id }: { slug: string; id: string }) {
  const { tenant, failed } = useTenant(slug);
  // Undefined on the server, which cannot know what this tab holds.
  const stored = useSyncExternalStore(
    noSubscribe,
    () => readStoredBooking(slug, id),
    () => undefined,
  );

  if (stored === undefined) return <div className="min-h-screen bg-[var(--wb-bg)]" />;
  const booking = parseBooking(stored);

  // Another device, blocked storage or a made-up link: nothing is claimed here.
  if (!booking) {
    return (
      <div className="min-h-screen bg-[var(--wb-bg)] flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          {tenant && <WashHeader slug={slug} tenant={tenant} heading="p" />}
          <div className="rounded-2xl border border-[var(--wb-border)] p-6 text-center space-y-4">
            <p className="font-semibold text-[var(--wb-fg)]">Podaci o rezervaciji nisu dostupni na ovom uređaju.</p>
            <p className="text-sm text-[var(--wb-fg)]">
              Ako ste dobili potvrdu emailom, rezervacija je upisana. U suprotnom pozovite perionicu.
            </p>
            <Link
              href={`/book/${slug}`}
              className="inline-block py-2.5 px-4 rounded-lg text-sm font-semibold border border-[var(--wb-border)] text-[var(--wb-fg)] hover:border-[var(--wb-fg)]/30 transition-colors"
            >
              Nazad na rezervaciju
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { name, service, startsAt, endsAt, price, plate, emailSent } = booking;
  const dateText = formatDateSr(new Date(startsAt), { weekday: true, timeZone: "Europe/Belgrade" });
  const priceText = price ? price.toLocaleString("sr-Latn-RS") : null;

  return (
    <div className="min-h-screen bg-[var(--wb-bg)] flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4">
        {tenant && <WashHeader slug={slug} tenant={tenant} heading="p" />}

        <div className="rounded-2xl border border-[var(--wb-border)] p-6 space-y-6">
          <div className="space-y-1">
            <p className="text-[var(--wb-fg)]">Pozdrav, {name}!</p>
            {/* Must match the confirmation email verbatim — same system,
                same promise, no mention of a second "now confirmed" email
                since none exists. */}
            <p className="text-[var(--wb-fg)]">Vaša rezervacija je primljena. Termin je rezervisan za vas.</p>
          </div>

          <div className="rounded-xl border border-[var(--wb-border)] py-4 text-center space-y-1">
            <div className="text-sm text-[var(--wb-fg)]">{dateText}</div>
            <div className="text-3xl font-bold text-[var(--wb-fg)]">{formatTimeSr(startsAt)}</div>
          </div>

          {/* No bay/box shown here on purpose — it means nothing to the
              customer and sets an expectation (a specific physical bay)
              the wash doesn't have to honor if a car gets moved. */}
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-[var(--wb-muted)]">Usluga</dt>
              <dd className="font-medium text-[var(--wb-fg)] text-right">{service}</dd>
            </div>
            {priceText && (
              <div className="flex justify-between gap-4">
                <dt className="text-[var(--wb-muted)]">Cena</dt>
                <dd className="font-medium text-[var(--wb-fg)] text-right">{priceText} RSD</dd>
              </div>
            )}
            {plate && (
              <div className="flex justify-between gap-4">
                <dt className="text-[var(--wb-muted)]">Tablica</dt>
                <dd className="font-medium text-[var(--wb-fg)] text-right">{plate}</dd>
              </div>
            )}
          </dl>

          <p className="text-sm text-[var(--wb-muted)]">
            {emailSent
              ? "Potvrda je poslata na vašu email adresu."
              : "Rezervacija je primljena. Potvrdu nismo uspeli da pošaljemo emailom. Napravite snimak ekrana ili dodajte termin u kalendar."}
          </p>

          {tenant && (
            <p className="text-sm text-[var(--wb-fg)]">
              {tenant.phone ? (
                <>
                  Ako ne možete da dođete, otkažite termin pozivom na{" "}
                  <a href={telHref(tenant.phone)} className="font-semibold whitespace-nowrap text-[var(--wb-accent)] underline">
                    {tenant.phone}
                  </a>
                  .
                </>
              ) : (
                "Ako ne možete da dođete, javite se perionici."
              )}
            </p>
          )}

          <div className="space-y-2">
            <AddToCalendarButton
              // Waits for the address, so the event is not saved without it.
              disabled={!tenant && !failed}
              serviceName={service}
              tenantName={tenant?.name ?? "WashBookPro"}
              startsAt={startsAt}
              endsAt={endsAt}
              address={tenant?.address}
              plateNumber={plate ?? null}
            />
            <Link
              href={`/book/${slug}`}
              className="block w-full py-2.5 px-4 rounded-lg text-sm font-semibold text-center bg-[var(--wb-accent)] text-[var(--wb-on-accent)]"
            >
              Nova rezervacija
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
