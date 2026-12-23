import { useEffect, useState } from "react";
import { getAvailability, Timeslot } from "@/lib/booking-api";

interface AvailabilityState {
    slots: Timeslot[];
    loading: boolean;
    error: boolean;
}

// Same single-fetch-point principle as useServices: both the desktop and
// mobile trees stay mounted at once, so this is called once by BookingFlow
// and the result passed down via props, instead of fetching inside the step
// component that renders in both trees.
export function useAvailability(
    slug: string,
    serviceId: string | undefined,
    date: string | undefined,
    refreshToken: number,
): AvailabilityState {
    const wanted = serviceId && date ? `${slug}|${serviceId}|${date}|${refreshToken}` : null;
    // The answer is kept with what was asked, so that the first render after a new
    // pick already says "loading" and never shows the times of the previous one.
    const [answer, setAnswer] = useState<{ key: string; slots: Timeslot[]; error: boolean } | null>(null);

    useEffect(() => {
        if (!wanted || !serviceId || !date) return;

        let cancelled = false;
        getAvailability(slug, date, serviceId)
            .then((data) => {
                if (!cancelled) setAnswer({ key: wanted, slots: data, error: false });
            })
            .catch(() => {
                if (!cancelled) setAnswer({ key: wanted, slots: [], error: true });
            });
        return () => {
            cancelled = true;
        };
    }, [wanted, slug, serviceId, date]);

    const current = answer && answer.key === wanted ? answer : null;
    return { slots: current?.slots ?? [], loading: wanted !== null && !current, error: current?.error ?? false };
}
