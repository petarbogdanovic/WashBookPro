"use client";

import { useState } from "react";
import { initials } from "@/lib/brand";

// The logo is only ever an <img>: an uploaded file is never put into the page as
// markup. Without one (or when it does not load) the initials stand in.
export function BrandLogo({ src, name, className }: { src: string | null; name: string; className: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  const box = `shrink-0 rounded-lg border border-[var(--wb-border)] bg-[var(--wb-surface,white)] ${className}`;

  if (src && src !== broken) {
    // eslint-disable-next-line @next/next/no-img-element -- served by the API, already small
    return <img src={src} alt={`Logo: ${name}`} onError={() => setBroken(src)} className={`${box} object-contain`} />;
  }
  return (
    <span aria-hidden className={`${box} flex items-center justify-center text-base font-bold text-[var(--wb-fg)]`}>
      {initials(name)}
    </span>
  );
}
