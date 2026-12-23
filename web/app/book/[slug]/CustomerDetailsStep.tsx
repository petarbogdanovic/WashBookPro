"use client";

import Link from "next/link";
import { customerNameError, plateNumberError } from "@/lib/booking-api";
import { BookingAction, BookingState } from "./bookingReducer";

interface Props {
    slug: string;
    state: BookingState;
    dispatch: (action: BookingAction) => void;
}

const inputClass =
    "w-full rounded-xl border border-[var(--wb-border)] bg-white px-4 py-2.5 text-sm text-[var(--wb-fg)] outline-none transition-colors focus:border-[var(--wb-accent)]";
const labelClass = "block text-sm font-medium text-[var(--wb-fg)] mb-1.5";

// Gate D3: real step 3. Plain controlled inputs dispatching SET_FIELD — no local
// form state, the reducer is the single source of truth (same as D1/D2). The one
// checks here are the name and the plate, which the server would refuse; the rest
// is left to it.
export function CustomerDetailsStep({ slug, state, dispatch }: Props) {
    const nameError = customerNameError(state.customerName ?? "");
    const plateError = plateNumberError(state.plateNumber ?? "");
    const setField = (field: "customerName" | "customerPhone" | "customerEmail" | "notes" | "plateNumber", value: string) =>
        dispatch({ type: "SET_FIELD", field, value });

    return (
        <div className="space-y-6">
            <h2 className="text-xl font-bold text-[var(--wb-fg)]">Podaci</h2>

            <div className="space-y-4">
                <div>
                    <label className={labelClass}>Ime i prezime</label>
                    <input
                        type="text"
                        className={inputClass}
                        value={state.customerName ?? ""}
                        maxLength={201}
                        aria-invalid={nameError !== null}
                        onChange={(e) => setField("customerName", e.target.value)}
                    />
                    {nameError && (
                        <p role="alert" className="mt-1.5 text-sm text-[var(--wb-danger)]">
                            {nameError}
                        </p>
                    )}
                </div>

                <div>
                    <label className={labelClass}>Telefon</label>
                    <input
                        type="tel"
                        className={inputClass}
                        value={state.customerPhone ?? ""}
                        maxLength={50}
                        onChange={(e) => setField("customerPhone", e.target.value)}
                    />
                </div>

                <div>
                    <label className={labelClass}>Email</label>
                    <input
                        type="email"
                        className={inputClass}
                        value={state.customerEmail ?? ""}
                        maxLength={256}
                        onChange={(e) => setField("customerEmail", e.target.value)}
                    />
                </div>

                <div>
                    <label className={labelClass}>Registarska tablica (opciono)</label>
                    <input
                        type="text"
                        className={inputClass}
                        value={state.plateNumber ?? ""}
                        maxLength={16}
                        aria-invalid={plateError !== null}
                        // Uppercase live so the canonical form is visible while typing;
                        // trim only on blur, so a space between words isn't stripped
                        // mid-keystroke. Format isn't validated — locked in Gate A,
                        // plates vary and ANPR matching happens later.
                        onChange={(e) => setField("plateNumber", e.target.value.toUpperCase())}
                        onBlur={(e) => setField("plateNumber", e.target.value.trim())}
                    />
                    {plateError && (
                        <p role="alert" className="mt-1.5 text-sm text-[var(--wb-danger)]">
                            {plateError}
                        </p>
                    )}
                </div>

                <div>
                    <label className={labelClass}>Napomena (opciono)</label>
                    <textarea
                        className={inputClass}
                        rows={3}
                        value={state.notes ?? ""}
                        maxLength={500}
                        onChange={(e) => setField("notes", e.target.value)}
                    />
                </div>
            </div>

            {/* A new tab, so what was typed here is not lost. */}
            <p className="text-sm text-[var(--wb-muted)]">
                Vaše podatke koristi perionica za ovu rezervaciju.{" "}
                <Link
                    href={`/book/${slug}/privatnost`}
                    target="_blank"
                    className="font-medium text-[var(--wb-accent)] underline"
                >
                    Obaveštenje o podacima o ličnosti
                </Link>
            </p>

            <div className="flex items-center gap-3 pt-2">
                <button
                    onClick={() => dispatch({ type: "BACK" })}
                    className="px-4 py-2.5 rounded-xl text-sm font-semibold text-[var(--wb-fg)] border border-[var(--wb-border)] hover:border-[var(--wb-fg)]/30 transition-colors"
                >
                    ← Nazad
                </button>
                <button
                    onClick={() => dispatch({ type: "ADVANCE" })}
                    disabled={nameError !== null || plateError !== null}
                    className="px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-[var(--wb-accent)] hover:bg-[var(--wb-accent)]/90 transition-colors disabled:opacity-50"
                >
                    Dalje
                </button>
            </div>
        </div>
    );
}
