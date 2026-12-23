"use client";

import { useId } from "react";
import Link from "next/link";
import { customerNameError, plateNumberError } from "@/lib/booking-api";
import { BookingAction, BookingState } from "./bookingReducer";

interface Props {
    slug: string;
    state: BookingState;
    dispatch: (action: BookingAction) => void;
}

const inputClass =
    "w-full rounded-xl border border-[var(--wb-border)] bg-white px-4 py-2.5 text-base lg:text-sm text-[var(--wb-fg)] outline-none transition-colors focus:border-[var(--wb-accent)]";
const labelClass = "block text-sm font-medium text-[var(--wb-fg)] mb-1.5";

// Gate D3: real step 3. Plain controlled inputs dispatching SET_FIELD — no local
// form state, the reducer is the single source of truth (same as D1/D2). The one
// checks here are the name and the plate, which the server would refuse; the rest
// is left to it.
export function CustomerDetailsStep({ slug, state, dispatch }: Props) {
    // Both trees are mounted, so fixed ids would repeat.
    const id = useId();
    const nameError = customerNameError(state.customerName ?? "");
    const plateError = plateNumberError(state.plateNumber ?? "");
    const setField = (field: "customerName" | "customerPhone" | "customerEmail" | "notes" | "plateNumber", value: string) =>
        dispatch({ type: "SET_FIELD", field, value });

    return (
        <div className="space-y-6">
            <h2 tabIndex={-1} className="text-xl font-bold text-[var(--wb-fg)] outline-none">
                Podaci
            </h2>

            <div className="space-y-4">
                <div>
                    <label htmlFor={`${id}-name`} className={labelClass}>Ime i prezime</label>
                    <input
                        id={`${id}-name`}
                        type="text"
                        autoComplete="name"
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
                    <label htmlFor={`${id}-phone`} className={labelClass}>Telefon</label>
                    <input
                        id={`${id}-phone`}
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        className={inputClass}
                        value={state.customerPhone ?? ""}
                        maxLength={50}
                        onChange={(e) => setField("customerPhone", e.target.value)}
                    />
                </div>

                <div>
                    <label htmlFor={`${id}-email`} className={labelClass}>Email</label>
                    <input
                        id={`${id}-email`}
                        type="email"
                        inputMode="email"
                        autoComplete="email"
                        className={inputClass}
                        value={state.customerEmail ?? ""}
                        maxLength={256}
                        onChange={(e) => setField("customerEmail", e.target.value)}
                    />
                </div>

                <div>
                    <label htmlFor={`${id}-plate`} className={labelClass}>Registarska tablica (opciono)</label>
                    <input
                        id={`${id}-plate`}
                        type="text"
                        autoCapitalize="characters"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck={false}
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
                    <label htmlFor={`${id}-notes`} className={labelClass}>Napomena (opciono)</label>
                    <textarea
                        id={`${id}-notes`}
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
                    className="font-medium text-[var(--wb-accent)] underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
                >
                    Obaveštenje o podacima o ličnosti
                </Link>
            </p>

            {/* On a phone the main button is on top, the way back under it. */}
            <div className="flex items-center gap-3 pt-2 max-lg:flex-col-reverse max-lg:items-stretch">
                <button
                    onClick={() => dispatch({ type: "BACK" })}
                    className="px-4 py-2.5 max-lg:min-h-11 rounded-xl text-sm font-semibold text-[var(--wb-fg)] border border-[var(--wb-border)] hover:border-[var(--wb-fg)]/30 transition-colors"
                >
                    ← Nazad
                </button>
                <button
                    onClick={() => dispatch({ type: "ADVANCE" })}
                    disabled={nameError !== null || plateError !== null}
                    className="px-4 py-2.5 max-lg:min-h-11 rounded-xl text-sm font-semibold text-white bg-[var(--wb-accent)] hover:bg-[var(--wb-accent)]/90 transition-colors disabled:opacity-50"
                >
                    Dalje
                </button>
            </div>
        </div>
    );
}
