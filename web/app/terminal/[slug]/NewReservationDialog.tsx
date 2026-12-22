"use client";

import { useState, useEffect } from "react";
import { getBays, getServices, createWalkIn, type BayOption, type ServiceOption } from "@/lib/terminal-api";
import { belgradeDateString, belgradeTimeString, belgradeWallTimeToUtcIso } from "@/lib/date-format";

interface Props {
  slug: string;
  // The day being viewed, preselected in the form.
  date: string;
  onClose: () => void;
  onSuccess: () => void;
}

function generateTimeSlots(): string[] {
  const slots: string[] = [];
  for (let h = 8; h < 18; h++) {
    slots.push(`${String(h).padStart(2, "0")}:00`);
    slots.push(`${String(h).padStart(2, "0")}:30`);
  }
  return slots;
}

const TIME_SLOTS = generateTimeSlots();

export default function NewReservationDialog({ slug, date, onClose, onSuccess }: Props) {
  const [bays, setBays] = useState<BayOption[]>([]);
  const [services, setServices] = useState<ServiceOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const now = new Date();
  const belgradeDate = belgradeDateString(now);
  const [belgradeHour, belgradeMinute] = belgradeTimeString(now).split(":").map(Number);
  const roundedTime = `${String(belgradeHour).padStart(2, "0")}:${belgradeMinute < 30 ? "00" : "30"}`;
  const initialTime = TIME_SLOTS.includes(roundedTime) ? roundedTime : "08:00";

  const [form, setForm] = useState({
    customerName: "",
    customerPhone: "",
    customerEmail: "",
    serviceId: "",
    bayId: "",
    date,
    time: initialTime,
    notes: "",
  });

  useEffect(() => {
    async function load() {
      try {
        const [b, s] = await Promise.all([getBays(slug), getServices(slug)]);
        setBays(b);
        setServices(s);
        if (b.length > 0) setForm(f => ({ ...f, bayId: b[0].id }));
        if (s.length > 0) setForm(f => ({ ...f, serviceId: s[0].id }));
      } catch {
        setError("Greška pri učitavanju podataka.");
      }
    }
    load();
  }, [slug]);

  function handleChange(e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) {
    setForm(f => ({ ...f, [e.target.name]: e.target.value }));
  }

  async function handleSubmit() {
    if (!form.customerName || !form.customerPhone || !form.serviceId || !form.bayId) {
      setError("Sva obavezna polja moraju biti popunjena.");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      await createWalkIn({
        customerName: form.customerName,
        customerPhone: form.customerPhone,
        customerEmail: form.customerEmail || undefined,
        serviceId: form.serviceId,
        bayId: form.bayId,
        startsAt: belgradeWallTimeToUtcIso(form.date, form.time),
        notes: form.notes || undefined,
      });
      onSuccess();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Greška pri kreiranju rezervacije.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-[var(--wb-overlay)] z-50 flex items-center justify-center p-4">
      <div className="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col rounded-2xl border border-[var(--wb-border)] bg-[var(--wb-surface)] text-[var(--wb-fg)]">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between px-6 py-4 border-b border-[var(--wb-border)]">
          <h2 className="text-xl font-bold">Nova rezervacija</h2>
          <button onClick={onClose} aria-label="Zatvori" className="size-14 text-3xl leading-none text-[var(--wb-muted)]">×</button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-4">
          <Field label="Ime i prezime *">
            <input name="customerName" maxLength={201} value={form.customerName} onChange={handleChange}
              className="input-field" placeholder="Marko Marković" />
          </Field>

          <Field label="Telefon *">
            <input name="customerPhone" maxLength={50} value={form.customerPhone} onChange={handleChange}
              className="input-field" placeholder="+381601234567" />
          </Field>

          <Field label="Email">
            <input name="customerEmail" maxLength={256} type="email" value={form.customerEmail} onChange={handleChange}
              className="input-field" placeholder="marko@email.com" />
          </Field>

          <Field label="Usluga *">
            <select name="serviceId" value={form.serviceId} onChange={handleChange} className="input-field">
              {services.map(s => (
                <option key={s.id} value={s.id}>{s.name} — {s.priceRsd.toLocaleString("sr-Latn-RS")} RSD</option>
              ))}
            </select>
          </Field>

          <Field label="Boks *">
            <select name="bayId" value={form.bayId} onChange={handleChange} className="input-field">
              {bays.map(b => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </Field>

          <Field label="Datum i vreme *">
            <div className="flex gap-3">
              <Field label="Datum *">
                <input
                  name="date"
                  type="date"
                  value={form.date}
                  onChange={handleChange}
                  min={belgradeDate}
                  className="input-field"
                />
              </Field>
              <Field label="Vreme *">
                <select name="time" value={form.time} onChange={handleChange} className="input-field">
                  {TIME_SLOTS.map((slot) => (
                    <option key={slot} value={slot}>{slot}</option>
                  ))}
                </select>
              </Field>
            </div>
          </Field>

          <Field label="Napomena">
            <textarea name="notes" maxLength={500} value={form.notes} onChange={handleChange}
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
        <div className="flex shrink-0 gap-3 px-6 py-4 border-t border-[var(--wb-border)]">
          <button onClick={onClose} className="min-h-14 flex-1 rounded-xl border border-[var(--wb-border-strong)] py-3 text-base font-semibold text-[var(--wb-fg)]">
            Otkaži
          </button>
          <button onClick={handleSubmit} disabled={loading}
            className="min-h-14 flex-1 rounded-xl bg-[var(--wb-accent)] py-3 text-base font-semibold text-[var(--wb-on-accent)] disabled:opacity-50">
            {loading ? "Kreiranje..." : "Kreiraj rezervaciju"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-base font-medium text-[var(--wb-muted)] mb-1.5">{label}</label>
      {children}
    </div>
  );
}