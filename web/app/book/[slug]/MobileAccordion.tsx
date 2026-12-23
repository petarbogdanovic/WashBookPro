"use client";

import { useLayoutEffect, useRef } from "react";
import { Service, Timeslot } from "@/lib/booking-api";
import { BookingAction, BookingState } from "./bookingReducer";
import { isStepFilled, stepSummaryLabel } from "./summary";
import { CategoryStep } from "./CategoryStep";
import { DateTimeStep } from "./DateTimeStep";
import { CustomerDetailsStep } from "./CustomerDetailsStep";
import { ConfirmationStep } from "./ConfirmationStep";
import { STEP_META } from "./stepMeta";
import type { OpeningHoursDay } from "@/lib/opening-hours";

interface Props {
    slug: string;
    services: Service[];
    loading: boolean;
    error: boolean;
    availabilitySlots: Timeslot[];
    availabilityLoading: boolean;
    availabilityError: boolean;
    openingHours?: OpeningHoursDay[];
    phone?: string | null;
    washName?: string;
    state: BookingState;
    dispatch: (action: BookingAction) => void;
}

// Mobile-only vertical accordion. Exactly one step is open (state.step);
// the rest render as collapsed rows — accent/filled if a value was picked,
// neutral/muted otherwise. Tapping a filled collapsed row reopens it. That tap
// (JUMP_TO_STEP, below) already doubles as mobile's "Promeni" — the existing
// downstream-cleanup reducer branches (SELECT_CATEGORY/SELECT_SERVICE/SELECT_DATE)
// fire naturally once the customer re-selects on the step they jumped back to.
export function MobileAccordion({
    slug,
    services,
    loading,
    error,
    availabilitySlots,
    availabilityLoading,
    availabilityError,
    openingHours,
    phone,
    washName,
    state,
    dispatch,
}: Props) {
    const listRef = useRef<HTMLDivElement>(null);
    const cardRef = useRef<HTMLDivElement>(null);
    const previous = useRef({ step: state.step, date: state.date });
    const awaitingTimes = useRef(false);

    // Keeps what the customer has to do next on the screen: the open step when the
    // step changes, and the times of a picked day once they have arrived.
    useLayoutEffect(() => {
        const before = previous.current;
        previous.current = { step: state.step, date: state.date };
        const list = listRef.current;
        const card = cardRef.current;
        // No boxes means this tree is the hidden one (desktop).
        if (!list || !card || list.getClientRects().length === 0) return;
        const behavior: ScrollBehavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "instant"
            : "smooth";

        if (before.step !== state.step) {
            awaitingTimes.current = false;
            // Without the extra height a short last step could not reach the top.
            list.style.minHeight =
                state.step === 1 ? "" : `calc(100svh + ${card.offsetTop - list.offsetTop}px)`;
            // The heading, not a field, so the on-screen keyboard stays closed.
            card.querySelector("h2")?.focus({ preventScroll: true });
            // Step 1 is shown with the whole header of the wash above it.
            if (state.step === 1) window.scrollTo({ top: 0, behavior });
            else card.scrollIntoView({ block: "start", behavior });
            return;
        }

        if (before.date !== state.date) awaitingTimes.current = true;
        if (awaitingTimes.current && !availabilityLoading) {
            awaitingTimes.current = false;
            card.querySelector("[data-times]")?.scrollIntoView({ block: "nearest", behavior });
        }
    }, [state.step, state.date, availabilityLoading]);

    return (
        <div ref={listRef} className="space-y-3">
            {STEP_META.map((meta) => {
                const isActive = meta.step === state.step;
                const filled = isStepFilled(meta.step, state);

                if (isActive) {
                    return (
                        <div
                            key={meta.step}
                            ref={cardRef}
                            className="scroll-mt-3 rounded-2xl border border-[var(--wb-accent)] bg-white p-5"
                        >
                            {meta.step === 1 ? (
                                <CategoryStep
                                    services={services}
                                    loading={loading}
                                    error={error}
                                    state={state}
                                    dispatch={dispatch}
                                />
                            ) : meta.step === 2 ? (
                                <DateTimeStep
                                    state={state}
                                    dispatch={dispatch}
                                    slots={availabilitySlots}
                                    loading={availabilityLoading}
                                    error={availabilityError}
                                    openingHours={openingHours}
                                />
                            ) : meta.step === 3 ? (
                                <CustomerDetailsStep slug={slug} state={state} dispatch={dispatch} />
                            ) : (
                                <ConfirmationStep
                                    slug={slug}
                                    phone={phone}
                                    washName={washName}
                                    state={state}
                                    dispatch={dispatch}
                                />
                            )}
                        </div>
                    );
                }

                return (
                    <button
                        key={meta.step}
                        type="button"
                        disabled={!filled}
                        onClick={() => filled && dispatch({ type: "JUMP_TO_STEP", step: meta.step })}
                        className={[
                            "w-full flex items-center justify-between rounded-2xl border px-5 py-4 text-left transition-colors",
                            filled
                                ? "border-[var(--wb-accent)]/40 bg-[var(--wb-accent)]/10 hover:bg-[var(--wb-accent)]/20 cursor-pointer"
                                : "border-[var(--wb-border)] bg-[var(--wb-bg)] cursor-default",
                        ].join(" ")}
                    >
                        <span
                            className={[
                                "font-mono text-xs uppercase tracking-widest",
                                filled ? "text-[var(--wb-accent)] font-semibold" : "text-[var(--wb-muted)]",
                            ].join(" ")}
                        >
                            {meta.title}
                        </span>
                        <span
                            className={[
                                "text-sm font-medium",
                                filled ? "text-[var(--wb-fg)]" : "text-[var(--wb-muted)]",
                            ].join(" ")}
                        >
                            {stepSummaryLabel(meta.step, state)}
                        </span>
                    </button>
                );
            })}
        </div>
    );
}
