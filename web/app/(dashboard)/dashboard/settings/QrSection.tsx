"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import QRCode from "qrcode";
import { tenantLogoUrl } from "@/lib/booking-api";
import { initials } from "@/lib/brand";
import { Section } from "../day/Section";
import { primaryButton, secondaryButton } from "../workers/styles";

// Only the sheet is printed, black on white in either theme.
const PRINT_CSS = `
.wb-print-sheet { display: none; }
@media print {
  @page { size: A4; margin: 15mm; }
  html, body { background: #fff !important; min-height: 0 !important; height: auto !important; color-scheme: light !important; }
  body > :not(.wb-print-sheet) { display: none !important; }
  .wb-print-sheet { display: flex; flex-direction: column; align-items: center; gap: 8mm; color: #000; text-align: center; overflow-wrap: anywhere; }
  .wb-print-logo { width: 40mm; height: 40mm; object-fit: contain; }
  .wb-print-initials { display: flex; align-items: center; justify-content: center; border: 0.5mm solid #000; border-radius: 4mm; font-size: 40pt; font-weight: 700; }
  .wb-print-code { width: 130mm; height: 130mm; }
}
`;

interface Props {
  slug: string;
  name: string;
  logoVersion: string | null;
}

export function QrSection({ slug, name, logoVersion }: Props) {
  // The address given to the generator and the picture it made of it.
  const [qr, setQr] = useState<{ url: string; png: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState<boolean | null>(null);
  const [brokenLogo, setBrokenLogo] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    const url = `${window.location.origin}/book/${slug}`;
    QRCode.toDataURL(url, { width: 1200, margin: 4, errorCorrectionLevel: "M" }).then(
      (png) => !ignore && setQr({ url, png }),
      () => !ignore && setFailed(true),
    );
    return () => {
      ignore = true;
    };
  }, [slug, attempt]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(qr!.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const logo = logoVersion ? tenantLogoUrl(slug, logoVersion) : null;

  return (
    <Section title="QR kod" id="qr-kod">
      <p className="text-sm text-[var(--wb-muted)]">
        Kupci ga skeniraju telefonom i otvaraju Vašu stranicu za zakazivanje.
      </p>
      {failed ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-[var(--wb-danger)]">
            QR kod nije napravljen. Pokušajte ponovo.
          </p>
          <button
            type="button"
            className={secondaryButton}
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            Pokušaj ponovo
          </button>
        </div>
      ) : !qr ? (
        <p className="text-sm text-[var(--wb-muted)]">Pravljenje QR koda…</p>
      ) : (
        <div className="space-y-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data URL made here */}
          <img src={qr.png} data-qr-value={qr.url} alt="QR kod stranice za zakazivanje" className="size-52 rounded-lg" />
          <p className="font-mono text-sm break-all">{qr.url}</p>
          <p className="text-sm text-[var(--wb-muted)]">
            „Štampaj“ daje gotov list za perionicu. „Preuzmi PNG“ daje samo sliku koda, za Vaš plakat ili cenovnik.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primaryButton} onClick={() => window.print()}>
              Štampaj
            </button>
            <a href={qr.png} download={`qr-${slug}.png`} className={secondaryButton}>
              Preuzmi PNG
            </a>
            <button type="button" className={secondaryButton} onClick={copy}>
              Kopiraj link
            </button>
          </div>
          <p role="status" className="text-sm text-[var(--wb-success)] empty:hidden">
            {copied ? "Link je kopiran. Nalepite ga na Instagram profil." : null}
          </p>
          {copied === false && (
            <p role="alert" className="text-sm text-[var(--wb-danger)]">
              Kopiranje nije uspelo. Označite link i kopirajte ga ručno.
            </p>
          )}
          {createPortal(
            <div className="wb-print-sheet">
              <style>{PRINT_CSS}</style>
              {logo && logo !== brokenLogo ? (
                // eslint-disable-next-line @next/next/no-img-element -- served by the API
                <img src={logo} alt="" onError={() => setBrokenLogo(logo)} className="wb-print-logo" />
              ) : (
                <div className="wb-print-logo wb-print-initials">{initials(name)}</div>
              )}
              <p style={{ fontSize: "28pt", fontWeight: 700 }}>{name}</p>
              <p style={{ fontSize: "22pt" }}>Zakažite pranje</p>
              {/* eslint-disable-next-line @next/next/no-img-element -- a data URL made here */}
              <img src={qr.png} alt="" className="wb-print-code" />
              <p style={{ fontSize: "14pt" }}>{qr.url}</p>
            </div>,
            document.body,
          )}
        </div>
      )}
    </Section>
  );
}
