"use client";

import { useEffect, useState } from "react";
import { BrandBand } from "@/components/brand/BrandBand";
import { tenantLogoUrl } from "@/lib/booking-api";
import { HEX_COLOR } from "@/lib/brand";
import type { TenantSettings, TenantSettingsInput } from "@/lib/dashboard-api";
import { Section } from "../day/Section";
import { secondaryButton } from "../workers/styles";
import { inputClass, SaveBar, useReportDirty, useSave, type ReportDirty } from "./form";

const TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_BYTES = 200 * 1024;

// A chosen file or a removal, waiting for "Sačuvaj".
type LogoChange = { file: File; url: string } | "remove" | null;

interface Props {
  settings: TenantSettings;
  save: (change: Partial<TenantSettingsInput>) => Promise<void>;
  saveLogo: (file: File | null) => Promise<void>;
  onDirty: ReportDirty;
}

export function LookSection({ settings, save, saveLogo, onDirty }: Props) {
  const [logo, setLogo] = useState<LogoChange>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // Null while nothing was typed; an empty text means no color.
  const [typedColor, setTypedColor] = useState<string | null>(null);
  const saving = useSave();

  const storedColor = settings.brandColor ?? "";
  const color = typedColor ?? storedColor;
  const colorChanged = color.toUpperCase() !== storedColor.toUpperCase();
  const dirty = logo !== null || colorChanged;
  useReportDirty(onDirty, "look", dirty);

  const previewUrl = logo && logo !== "remove" ? logo.url : null;
  useEffect(() => () => void (previewUrl && URL.revokeObjectURL(previewUrl)), [previewUrl]);

  const savedLogo = settings.logoVersion ? tenantLogoUrl(settings.slug, settings.logoVersion) : null;
  const shownLogo = logo === "remove" ? null : (previewUrl ?? savedLogo);

  function choose(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Cleared, so the same file can be chosen again.
    e.target.value = "";
    if (!file) return;
    saving.edited();
    if (!TYPES.includes(file.type)) return setFileError("Izaberite sliku u formatu PNG, JPG ili WebP.");
    if (file.size > MAX_BYTES) {
      return setFileError(
        `Slika ima ${Math.ceil(file.size / 1024)} KB, a najviše može 200 KB. Smanjite je pa je izaberite ponovo.`,
      );
    }
    setFileError(null);
    setLogo({ file, url: URL.createObjectURL(file) });
  }

  function changeColor(value: string) {
    setTypedColor(value);
    saving.edited();
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (color && !HEX_COLOR.test(color)) return saving.fail("Boju unesite u obliku #RRGGBB, na primer #1A2B3C.");
    const sentLogo = logo;
    const sentColor = typedColor;
    saving.run(async () => {
      // Each part that succeeded stays saved, also when the next one fails.
      if (sentLogo) {
        await saveLogo(sentLogo === "remove" ? null : sentLogo.file);
        setLogo((current) => (current === sentLogo ? null : current));
      }
      if (colorChanged) await save({ brandColor: color.toUpperCase() || null });
      setTypedColor((current) => (current === sentColor ? null : current));
    });
  }

  return (
    <Section title="Izgled">
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-medium">Logo</p>
          <p className="text-sm text-[var(--wb-muted)]">PNG, JPG ili WebP, najviše 200 KB.</p>
          <div className="flex flex-wrap gap-2">
            <label className={`${secondaryButton} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-[var(--wb-accent-text)]`}>
              {shownLogo ? "Zameni sliku" : "Izaberi sliku"}
              <input type="file" accept={TYPES.join(",")} onChange={choose} className="sr-only" />
            </label>
            {shownLogo && (
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  setFileError(null);
                  setLogo(settings.logoVersion ? "remove" : null);
                  saving.edited();
                }}
              >
                Ukloni logo
              </button>
            )}
          </div>
          {fileError && (
            <p role="alert" className="text-sm text-[var(--wb-danger)]">
              {fileError}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <label htmlFor="wash-color" className="text-sm font-medium">
            Boja zaglavlja
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="color"
              aria-label="Izbor boje"
              // The picker needs a value; this one is not saved unless picked.
              value={HEX_COLOR.test(color) ? color.toLowerCase() : "#2563eb"}
              onChange={(e) => changeColor(e.target.value.toUpperCase())}
              className="h-11 w-14 cursor-pointer rounded-lg border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] p-1"
            />
            <input
              id="wash-color"
              value={color}
              maxLength={7}
              placeholder="#RRGGBB"
              autoComplete="off"
              onChange={(e) => changeColor(e.target.value.trim())}
              className={`${inputClass} w-32! font-mono`}
            />
            <button type="button" className={secondaryButton} onClick={() => changeColor("")}>
              Bez boje
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <p className="text-sm text-[var(--wb-muted)]">Pregled zaglavlja</p>
          <div role="group" aria-label="Pregled zaglavlja" className="overflow-hidden rounded-xl border border-[var(--wb-border)]">
            <BrandBand name={settings.name} logoSrc={shownLogo} color={color} />
          </div>
        </div>

        <SaveBar save={saving} dirty={dirty} />
      </form>
    </Section>
  );
}
