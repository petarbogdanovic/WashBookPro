"use client";

import { useState, useEffect, useRef } from "react";
import { ApiError } from "@/lib/api";
import type { Timeslot } from "@/lib/booking-api";
import {
  createWalkIn,
  getBays,
  getReservations,
  getServices,
  type BayOption,
  type ServiceOption,
  type TerminalReservation,
} from "@/lib/terminal-api";
import {
  belgradeDateString,
  belgradeNoon,
  belgradeTimeString,
  belgradeWallTimeToUtcIso,
  formatDateSr,
  formatTimeSr,
} from "@/lib/date-format";
import CalendarDialog from "./CalendarDialog";
import { useFreeSlots } from "./useFreeSlots";

interface Props {
  slug: string;
  // The day being viewed, preselected in the form.
  date: string;
  today: string;
  onClose: () => void;
  onSuccess: () => void;
}

const TAKEN = "Taj termin je zauzet, izaberite drugi.";
const PAST = "To vreme je već prošlo.";
const NOT_CHECKED = "Nema veze sa serverom. Pokušajte ponovo.";
const CHECK_TIMEOUT_MS = 10_000;
const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

// A booking that was sent and never answered: it may have been saved.
interface Attempt {
  date: string;
  bayId: string;
  startsAt: string;
  phone: string;
  name: string;
  serviceId: string;
  email: string;
  notes: string;
}

interface Saved {
  attempt: Attempt;
  reservation: TerminalReservation;
}

async function findSaved(attempts: Attempt[]): Promise<Saved | null> {
  for (const a of attempts) {
    const booked = await getReservations(a.date, AbortSignal.timeout(CHECK_TIMEOUT_MS));
    const found = booked.find(
      (r) =>
        r.status !== 4 &&
        r.status !== 5 &&
        r.bay.id === a.bayId &&
        r.customer.phone === a.phone &&
        Date.parse(r.startsAt) === Date.parse(a.startsAt),
    );
    if (found) return { attempt: a, reservation: found };
  }
  return null;
}

// The server's answers are in English, so only the status is read.
function failureMessage(err: unknown): string {
  if (!(err instanceof ApiError) || err.status === 0) {
    return "Nema veze sa serverom. Proverite da li je termin upisan, pa pokušajte ponovo.";
  }
  if (err.status === 400) return "Proverite unete podatke.";
  if (err.status === 401 || err.status === 403) return "Prijava je istekla. Prijavite se ponovo.";
  if (err.status === 404) return "Usluga ili boks više nisu dostupni. Zatvorite formu i otvorite je ponovo.";
  return "Rezervacija nije sačuvana. Pokušajte ponovo.";
}

const choice = "min-h-14 rounded-xl border-2 px-3 text-base font-semibold";
const chosen = "border-[var(--wb-accent)] bg-[var(--wb-accent)] text-[var(--wb-on-accent)]";
const notChosen = "border-[var(--wb-border-strong)] text-[var(--wb-fg)]";
const retryButton =
  "min-h-14 rounded-xl border border-[var(--wb-border-strong)] px-5 text-base font-semibold text-[var(--wb-fg)]";

export default function NewReservationDialog({ slug, date, today, onClose, onSuccess }: Props) {
  const [lists, setLists] = useState<{ bays: BayOption[]; services: ServiceOption[] } | null>(null);
  const [listsFailed, setListsFailed] = useState(false);
  const [listsAttempt, setListsAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  // State alone would let a second tap in before the button is disabled.
  const inFlight = useRef(false);
  const unanswered = useRef<Attempt[]>([]);
  // An earlier attempt was saved, and it is not what the form now says.
  const [alreadySaved, setAlreadySaved] = useState<Saved | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    customerName: "",
    customerPhone: "",
    customerEmail: "",
    serviceId: "",
    date: date < today ? today : date,
    notes: "",
  });
  const [slot, setSlot] = useState<Timeslot | null>(null);
  // A time agreed outside the offered list.
  const [custom, setCustom] = useState<{ hour: string; minute: string; bayId: string } | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const free = useFreeSlots(slug, form.serviceId, form.date);

  // Left open over midnight: the chosen day is gone.
  if (form.date < today) {
    setForm({ ...form, date: today });
    setSlot(null);
    setCustom((c) => c && { ...c, hour: "", minute: "" });
  }

  const customTime = custom && custom.hour && custom.minute ? `${custom.hour}:${custom.minute}` : "";
  const chosenTime = custom ? customTime : slot ? formatTimeSr(slot.startsAt) : "";
  const chosenBay = custom ? lists?.bays.find((b) => b.id === custom.bayId)?.name : slot?.bayName;
  const longDate = formatDateSr(belgradeNoon(form.date), { weekday: true, timeZone: "Europe/Belgrade" });

  useEffect(() => {
    let current = true;
    Promise.all([getBays(slug), getServices(slug)])
      .then(([bays, services]) => {
        if (!current) return;
        setLists({ bays, services });
        setForm((f) => ({ ...f, serviceId: services[0]?.id ?? "" }));
      })
      .catch(() => current && setListsFailed(true));
    return () => {
      current = false;
    };
  }, [slug, listsAttempt]);

  function handleChange(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
    setForm((f) => ({ ...f, [e.target.name]: e.target.value }));
  }

  // A chosen time belongs to one service on one day.
  function choose(change: { serviceId: string } | { date: string }) {
    setForm((f) => ({ ...f, ...change }));
    setSlot(null);
    setCustom((c) => c && { ...c, hour: "", minute: "" });
    setError(null);
  }

  function toggleCustom() {
    setSlot(null);
    setError(null);
    setCustom((c) => (c ? null : { hour: "", minute: "", bayId: lists?.bays.length === 1 ? lists.bays[0].id : "" }));
  }

  function clearTime() {
    setSlot(null);
    setCustom((c) => c && { ...c, hour: "", minute: "" });
    free.reload();
  }

  function missing(): string | null {
    if (!form.serviceId) return "Izaberite uslugu.";
    if (!chosenTime) return "Izaberite vreme.";
    if (custom && !custom.bayId) return "Izaberite boks.";
    if (!form.customerName.trim()) return "Unesite ime i prezime.";
    if (!form.customerPhone.trim()) return "Unesite telefon.";
    const email = form.customerEmail.trim();
    if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) return "Email adresa nije ispravna.";
    return null;
  }

  async function handleSubmit() {
    if (inFlight.current) return;
    const problem = missing();
    if (problem) {
      setError(problem);
      return;
    }

    const name = form.customerName.trim();
    const phone = form.customerPhone.trim();
    const email = form.customerEmail.trim();
    const { notes } = form;
    const bayId = custom ? custom.bayId : slot!.bayId;
    const startsAt = custom ? belgradeWallTimeToUtcIso(form.date, customTime) : new Date(slot!.startsAt).toISOString();

    inFlight.current = true;
    setSending(true);
    setError(null);
    const stop = (message: string) => {
      setError(message);
      inFlight.current = false;
      setSending(false);
    };

    // True when an earlier attempt turned out to be saved, so nothing more is sent.
    // Success only if it is what the form says now: else the worker must be told.
    const settled = async () => {
      const found = await findSaved(unanswered.current);
      if (!found) return false;
      const a = found.attempt;
      if (
        a.bayId === bayId &&
        Date.parse(a.startsAt) === Date.parse(startsAt) &&
        a.name === name &&
        a.phone === phone &&
        a.serviceId === form.serviceId &&
        a.email === email &&
        a.notes === notes
      ) {
        onSuccess();
      } else {
        setAlreadySaved(found);
      }
      return true;
    };

    // Before anything is sent again: the earlier booking may be there already.
    try {
      if (await settled()) return;
    } catch {
      return stop(NOT_CHECKED);
    }

    // To the minute: "now" is still a time a worker can agree on.
    const now = new Date();
    if (startsAt < belgradeWallTimeToUtcIso(belgradeDateString(now), belgradeTimeString(now))) {
      clearTime();
      return stop(PAST);
    }

    try {
      await createWalkIn({
        customerName: name,
        customerPhone: phone,
        customerEmail: email || undefined,
        serviceId: form.serviceId,
        bayId,
        startsAt,
        notes: notes || undefined,
      });
      onSuccess();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // The first attempt may have landed after the check above.
        try {
          if (await settled()) return;
        } catch {
          return stop(NOT_CHECKED);
        }
        clearTime();
        return stop(TAKEN);
      }
      if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) {
        unanswered.current.push({ date: form.date, bayId, startsAt, phone, name, serviceId: form.serviceId, email, notes });
      }
      stop(failureMessage(err));
    }
  }

  if (alreadySaved) {
    const { customer, service, startsAt, bay } = alreadySaved.reservation;
    const saved = [
      customer.name,
      service.name,
      formatDateSr(new Date(startsAt), { weekday: true, timeZone: "Europe/Belgrade" }),
      formatTimeSr(startsAt),
      bay.name,
    ].join(" · ");
    return (
      <div className="fixed inset-0 bg-[var(--wb-overlay)] z-50 flex items-center justify-center p-4">
        <div className="w-full max-w-lg space-y-4 rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] p-6 text-[var(--wb-fg)]">
          <h2 className="text-xl font-bold">Zakaži termin</h2>
          <div role="alert" className="space-y-2 rounded-xl border-2 border-[var(--wb-warning)] px-4 py-3 text-xl">
            <p className="font-semibold">Ranija rezervacija je već upisana:</p>
            <p className="break-words">{saved}</p>
            <p className="font-semibold">Izmene iz forme nisu sačuvane. Proverite je u listi termina.</p>
          </div>
          <button onClick={onClose} className="min-h-14 w-full rounded-xl bg-[var(--wb-accent)] text-base font-semibold text-[var(--wb-on-accent)]">
            U redu
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-[var(--wb-overlay)] z-50 flex items-center justify-center p-4">
      <div className="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] text-[var(--wb-fg)]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between px-6 py-4 border-b border-[var(--wb-border)]">
          <h2 className="text-xl font-bold">Zakaži termin</h2>
          <button onClick={onClose} disabled={sending} aria-label="Zatvori" className="size-14 text-3xl leading-none text-[var(--wb-muted)] disabled:opacity-50">×</button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {listsFailed && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-base text-[var(--wb-danger)]">Greška pri učitavanju podataka.</p>
              <button
                type="button"
                onClick={() => {
                  setListsFailed(false);
                  setListsAttempt((n) => n + 1);
                }}
                className={retryButton}
              >
                Pokušaj ponovo
              </button>
            </div>
          )}

          <Field label="Usluga *" id="phone-service">
            <select
              id="phone-service"
              name="serviceId"
              value={form.serviceId}
              onChange={(e) => choose({ serviceId: e.target.value })}
              className="input-field"
            >
              {lists?.services.map((s) => (
                <option key={s.id} value={s.id}>{s.name} — {s.priceRsd.toLocaleString("sr-Latn-RS")} RSD</option>
              ))}
            </select>
          </Field>

          <Field label="Datum *" id="phone-date">
            <button
              id="phone-date"
              type="button"
              aria-haspopup="dialog"
              onClick={() => setCalendarOpen(true)}
              className="input-field text-left font-semibold"
            >
              {longDate}
            </button>
          </Field>

          <div role="group" aria-labelledby="phone-time-label" className="space-y-3">
            <p id="phone-time-label" className="text-base font-medium text-[var(--wb-muted)]">Vreme *</p>

            {!custom && form.serviceId && (
              <>
                {free.failed ? (
                  <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-[var(--wb-danger)] px-4 py-3">
                    <p className="text-base text-[var(--wb-danger)]">Greška pri učitavanju termina.</p>
                    <button type="button" onClick={free.reload} className={retryButton}>
                      Pokušaj ponovo
                    </button>
                  </div>
                ) : free.slots === null ? (
                  <p className="text-base text-[var(--wb-muted)]">Učitavanje termina...</p>
                ) : free.slots.length === 0 ? (
                  <p className="text-base text-[var(--wb-muted)]">
                    Nema slobodnih termina za ovaj dan. Izaberite drugi datum ili „Drugo vreme“.
                  </p>
                ) : (
                  <div data-testid="free-slots" className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {free.slots.map((s) => {
                      const selected = slot?.startsAt === s.startsAt && slot.bayId === s.bayId;
                      return (
                        <button
                          key={`${s.bayId}-${s.startsAt}`}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            setSlot(s);
                            setError(null);
                          }}
                          className={`${choice} py-1 ${selected ? chosen : notChosen}`}
                        >
                          <span className="block font-mono text-lg">{formatTimeSr(s.startsAt)}</span>{" "}
                          <span className="block text-sm font-medium">{s.bayName}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            <button
              type="button"
              aria-expanded={custom !== null}
              onClick={toggleCustom}
              disabled={!lists}
              className={`${retryButton} w-full disabled:opacity-50`}
            >
              {custom ? "Slobodni termini" : "Drugo vreme"}
            </button>

            {custom && lists && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {([["hour", "Sat", HOURS], ["minute", "Minuti", MINUTES]] as const).map(([part, label, values]) => (
                    <select
                      key={part}
                      aria-label={label}
                      value={custom[part]}
                      onChange={(e) => {
                        setCustom({ ...custom, [part]: e.target.value });
                        setError(null);
                      }}
                      className="input-field font-mono"
                    >
                      <option value="" disabled>{label}</option>
                      {values.map((value) => (
                        <option key={value} value={value}>{value}</option>
                      ))}
                    </select>
                  ))}
                </div>
                <div role="group" aria-label="Boks" className="grid grid-cols-2 gap-2">
                  {lists.bays.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      aria-pressed={custom.bayId === b.id}
                      onClick={() => {
                        setCustom({ ...custom, bayId: b.id });
                        setError(null);
                      }}
                      className={`${choice} ${custom.bayId === b.id ? chosen : notChosen}`}
                    >
                      {b.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <Field label="Ime i prezime *" id="phone-name">
            <input id="phone-name" name="customerName" maxLength={201} value={form.customerName} onChange={handleChange}
              className="input-field" placeholder="Marko Marković" />
          </Field>

          <Field label="Telefon *" id="phone-phone">
            <input id="phone-phone" name="customerPhone" type="tel" maxLength={50} value={form.customerPhone} onChange={handleChange}
              className="input-field" placeholder="+381601234567" />
          </Field>

          <Field label="Email" id="phone-email">
            <input id="phone-email" name="customerEmail" maxLength={256} type="email" value={form.customerEmail} onChange={handleChange}
              className="input-field" placeholder="marko@email.com" />
          </Field>

          <Field label="Napomena" id="phone-notes">
            <textarea id="phone-notes" name="notes" maxLength={500} value={form.notes} onChange={handleChange}
              className="input-field resize-none" rows={2} placeholder="Opciono..." />
          </Field>
        </div>

        {/* Outside the scrolling body: seen next to the button that caused it. */}
        {error && (
          <div
            role="alert"
            className="mx-6 mt-3 shrink-0 rounded-xl border-2 border-[var(--wb-danger)] px-4 py-3 text-base text-[var(--wb-danger)]"
          >
            {error}
          </div>
        )}

        {/* Footer */}
        {/* The chosen time stays in sight while the customer is typed in. */}
        <p data-testid="chosen-time" className="mt-3 shrink-0 border-t border-[var(--wb-border)] px-6 pt-3 text-base font-semibold">
          {chosenTime ? [longDate, chosenTime, chosenBay].filter(Boolean).join(" · ") : "Izaberite vreme"}
        </p>
        <div className="flex shrink-0 gap-3 px-6 py-4">
          <button onClick={onClose} disabled={sending} className="min-h-14 flex-1 rounded-xl border border-[var(--wb-border-strong)] py-3 text-base font-semibold text-[var(--wb-fg)] disabled:opacity-50">
            Otkaži
          </button>
          <button onClick={handleSubmit} disabled={sending}
            className="min-h-14 flex-1 rounded-xl bg-[var(--wb-accent)] py-3 text-base font-semibold text-[var(--wb-on-accent)] disabled:opacity-50">
            {sending ? "Kreiranje..." : "Kreiraj rezervaciju"}
          </button>
        </div>
      </div>

      {calendarOpen && (
        <CalendarDialog
          date={form.date}
          today={today}
          min={today}
          onPick={(picked) => {
            setCalendarOpen(false);
            if (picked !== form.date) choose({ date: picked });
          }}
          onClose={() => setCalendarOpen(false)}
        />
      )}
    </div>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="block text-base font-medium text-[var(--wb-muted)] mb-1.5">{label}</label>
      {children}
    </div>
  );
}
