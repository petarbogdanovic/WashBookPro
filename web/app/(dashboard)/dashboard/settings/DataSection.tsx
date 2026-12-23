"use client";

import Link from "next/link";
import { useState } from "react";
import type { TenantSettings, TenantSettingsInput } from "@/lib/dashboard-api";
import { Section } from "../day/Section";
import { inputClass, SaveBar, useReportDirty, useSave, type ReportDirty } from "./form";

type Fields = { name: string; address: string; phone: string };

interface Props {
  settings: TenantSettings;
  save: (change: Partial<TenantSettingsInput>) => Promise<void>;
  onDirty: ReportDirty;
}

export function DataSection({ settings, save, onDirty }: Props) {
  const stored: Fields = { name: settings.name, address: settings.address ?? "", phone: settings.phone ?? "" };
  // Only what was typed; the rest follows what is saved.
  const [typed, setTyped] = useState<Partial<Fields>>({});
  const values = { ...stored, ...typed };
  const saving = useSave();
  const dirty = (Object.keys(typed) as (keyof Fields)[]).some((field) => typed[field] !== stored[field]);
  useReportDirty(onDirty, "data", dirty);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const name = values.name.trim();
    if (name.length < 2 || name.length > 100) return saving.fail("Naziv mora imati od 2 do 100 znakova.");
    const sent = typed;
    saving.run(async () => {
      await save({ name, address: values.address.trim() || null, phone: values.phone.trim() || null });
      // Unless something was typed while the save was on its way.
      setTyped((current) => (current === sent ? {} : current));
    });
  }

  const field = (key: keyof Fields, label: string, maxLength: number, type = "text") => (
    <div className="space-y-1">
      <label htmlFor={`wash-${key}`} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={`wash-${key}`}
        type={type}
        maxLength={maxLength}
        value={values[key]}
        onChange={(e) => {
          const { value } = e.target;
          setTyped((prev) => ({ ...prev, [key]: value }));
          saving.edited();
        }}
        className={inputClass}
      />
    </div>
  );

  return (
    <Section title="Podaci">
      <form onSubmit={handleSubmit} noValidate className="space-y-3">
        {field("name", "Naziv perionice", 100)}
        {field("address", "Adresa", 200)}
        {field("phone", "Telefon", 32, "tel")}
        <p className="text-sm text-[var(--wb-muted)]">
          Stranica za zakazivanje:{" "}
          <Link
            href={`/book/${settings.slug}`}
            target="_blank"
            className="font-mono break-all text-[var(--wb-accent-text)] underline"
          >
            /book/{settings.slug}
          </Link>
        </p>
        <SaveBar save={saving} dirty={dirty} />
      </form>
    </Section>
  );
}
