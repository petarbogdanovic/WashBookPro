"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Phone } from "lucide-react";
import {
    createReservation,
    ReservationConflictError,
    ReservationRateLimitError,
    ReservationRejectedError,
} from "@/lib/booking-api";
import { formatDateSr, formatTimeSr } from "@/lib/date-format";
import { BookingAction, BookingState } from "./bookingReducer";
import { parseLocalDateString } from "./DateTimeStep";
import { serviceLabel } from "./summary";
import { saveBooking } from "./success/bookingStore";
import { telHref } from "./WashHeader";

interface Props {
    slug: string;
    // The wash's number, offered when online booking is limited.
    phone?: string | null;
    // Given on a phone only, where the header is above the screen at this step.
    washName?: string;
    state: BookingState;
    dispatch: (action: BookingAction) => void;
}

// Gate D4: real step 4 — review + submit. On 409 (slot taken while the customer
// filled in later steps) we don't show a bare error here: dispatch SLOT_TAKEN, which
// sends them back to step 2 with the stale slot cleared and a fresh availability
// fetch triggered (see availabilityRefreshToken in bookingReducer.ts) — everything
// else they typed survives. A 400 with a message shows it, with a way back to the
// customer's data. Any other failure (network/500) is a plain inline message.
export function ConfirmationStep({ slug, phone, washName, state, dispatch }: Props) {
    const router = useRouter();
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // The server refused what was typed, so the way back is offered with the message.
    const [rejected, setRejected] = useState(false);
    // Too many attempts: calling the wash is the other way to a booking.
    const [limited, setLimited] = useState(false);

    const handleConfirm = async () => {
        if (!state.slot || !state.serviceId) return;
        setSubmitting(true);
        setError(null);
        setRejected(false);
        setLimited(false);
        try {
            const result = await createReservation({
                tenantSlug: slug,
                serviceId: state.serviceId,
                bayId: state.slot.bayId,
                startsAt: state.slot.startsAt,
                plateNumber: state.plateNumber || undefined,
                customerName: state.customerName ?? "",
                customerPhone: state.customerPhone ?? "",
                customerEmail: state.customerEmail ?? "",
                notes: state.notes || undefined,
            });

            // Only what the success page shows; the email is not kept, the page
            // says a confirmation was sent without repeating the address.
            saveBooking(slug, result.id, {
                name: state.customerName ?? "",
                service: state.serviceName ?? "",
                startsAt: state.slot.startsAt,
                endsAt: state.slot.endsAt,
                price: state.servicePriceRsd ?? 0,
                plate: state.plateNumber || undefined,
                emailSent: result.emailSent,
            });
            router.push(`/book/${slug}/success?id=${encodeURIComponent(result.id)}`);
        } catch (err) {
            if (err instanceof ReservationConflictError) {
                dispatch({ type: "SLOT_TAKEN" });
                return;
            }
            if (err instanceof ReservationRateLimitError) {
                setError(err.serverMessage ?? "Previše pokušaja rezervacije. Pokušajte ponovo za nekoliko minuta.");
                setLimited(true);
                setSubmitting(false);
                return;
            }
            if (err instanceof ReservationRejectedError) {
                setError(err.message);
                setRejected(true);
                setSubmitting(false);
                return;
            }
            setError("Greška pri slanju rezervacije. Pokušajte ponovo.");
            setSubmitting(false);
        }
    };

    return (
        <div className="space-y-6">
            <h2 tabIndex={-1} className="text-xl font-bold text-[var(--wb-fg)] outline-none">
                Potvrda
            </h2>

            {/* A long email or note wraps instead of widening a phone's screen. */}
            <dl className="space-y-3 text-sm [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere]">
                {washName && (
                    <div className="flex justify-between gap-4 lg:hidden">
                        <dt className="text-[var(--wb-muted)] shrink-0">Perionica</dt>
                        <dd className="font-medium text-[var(--wb-fg)] text-right">{washName}</dd>
                    </div>
                )}

                <div className="flex justify-between gap-4">
                    <dt className="text-[var(--wb-muted)] shrink-0">Usluga</dt>
                    <dd className="font-medium text-[var(--wb-fg)] text-right">
                        <div>{serviceLabel(state)}</div>
                        {state.serviceDurationMinutes != null && state.servicePriceRsd != null && (
                            <div className="text-[var(--wb-muted)]">
                                {state.serviceDurationMinutes} min · {state.servicePriceRsd} RSD
                            </div>
                        )}
                    </dd>
                </div>

                <div className="flex justify-between gap-4">
                    <dt className="text-[var(--wb-muted)] shrink-0">Termin</dt>
                    <dd className="font-medium text-[var(--wb-fg)] text-right">
                        <div>{state.date && formatDateSr(parseLocalDateString(state.date))}</div>
                        {state.slot && (
                            <div>
                                {formatTimeSr(state.slot.startsAt)} · {state.slot.bayName}
                            </div>
                        )}
                    </dd>
                </div>

                <div className="flex justify-between gap-4">
                    <dt className="text-[var(--wb-muted)] shrink-0">Ime i prezime</dt>
                    <dd className="font-medium text-[var(--wb-fg)] text-right">{state.customerName}</dd>
                </div>

                <div className="flex justify-between gap-4">
                    <dt className="text-[var(--wb-muted)] shrink-0">Telefon</dt>
                    <dd className="font-medium text-[var(--wb-fg)] text-right">{state.customerPhone}</dd>
                </div>

                <div className="flex justify-between gap-4">
                    <dt className="text-[var(--wb-muted)] shrink-0">Email</dt>
                    <dd className="font-medium text-[var(--wb-fg)] text-right">{state.customerEmail}</dd>
                </div>

                {state.plateNumber && (
                    <div className="flex justify-between gap-4">
                        <dt className="text-[var(--wb-muted)] shrink-0">Tablica</dt>
                        <dd className="font-medium text-[var(--wb-fg)] text-right">{state.plateNumber}</dd>
                    </div>
                )}

                {state.notes && (
                    <div className="flex justify-between gap-4">
                        <dt className="text-[var(--wb-muted)] shrink-0">Napomena</dt>
                        <dd className="font-medium text-[var(--wb-fg)] text-right">{state.notes}</dd>
                    </div>
                )}
            </dl>

            {error && (
                <div role="alert" className="text-sm">
                    <p className="text-[var(--wb-danger)]">{error}</p>
                    {limited && phone && (
                        <a
                            href={telHref(phone)}
                            className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-[var(--wb-accent)] underline"
                        >
                            <Phone className="size-4" aria-hidden />
                            {phone}
                        </a>
                    )}
                    {rejected && (
                        <button
                            onClick={() => dispatch({ type: "JUMP_TO_STEP", step: 3 })}
                            className="mt-1 max-lg:block max-lg:min-h-11 font-semibold text-[var(--wb-accent)] underline"
                        >
                            Izmeni podatke
                        </button>
                    )}
                </div>
            )}

            <div className="flex items-center gap-3 pt-2 max-lg:flex-col-reverse max-lg:items-stretch">
                <button
                    onClick={() => dispatch({ type: "BACK" })}
                    disabled={submitting}
                    className="px-4 py-2.5 max-lg:min-h-11 rounded-xl text-sm font-semibold text-[var(--wb-fg)] border border-[var(--wb-border)] hover:border-[var(--wb-fg)]/30 transition-colors disabled:opacity-50"
                >
                    ← Nazad
                </button>
                <button
                    onClick={handleConfirm}
                    disabled={submitting}
                    className="px-4 py-2.5 max-lg:min-h-11 rounded-xl text-sm font-semibold text-white bg-[var(--wb-accent)] hover:bg-[var(--wb-accent)]/90 transition-colors disabled:opacity-50"
                >
                    {submitting ? "Slanje…" : "Potvrdi rezervaciju"}
                </button>
            </div>
        </div>
    );
}
