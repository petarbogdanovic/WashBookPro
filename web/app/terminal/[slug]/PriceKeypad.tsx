"use client";

import { useState } from "react";
import { Delete } from "lucide-react";
import { formatPriceText } from "./money";

const MAX_PRICE = 1_000_000;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0", "delete"];
const key =
  "flex h-[72px] items-center justify-center rounded-xl border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] font-mono text-3xl font-semibold";

// Up to 1,000,000 with at most 2 decimals, as the server accepts it.
function isAllowed(price: string) {
  return /^(0|[1-9]\d*)(,\d{0,2})?$/.test(price) && Number(price.replace(",", ".")) <= MAX_PRICE;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  onDone: () => void;
}

export default function PriceKeypad({ value, onChange, onDone }: Props) {
  // The first digit replaces the price that was there.
  const [fresh, setFresh] = useState(true);

  function press(k: string) {
    setFresh(false);
    if (k === "delete") return onChange(value.slice(0, -1));
    const base = fresh || value === "0" ? "" : value;
    const next = k === "," ? `${base || "0"},` : base + k;
    if (isAllowed(next)) onChange(next);
    else if (fresh) setFresh(true);
  }

  return (
    <div role="group" aria-label="Tastatura za cenu" className="mx-auto max-w-md space-y-3">
      <p className="text-center font-mono text-4xl font-semibold" data-testid="price-display">
        {formatPriceText(value)} RSD
      </p>
      <div className="grid grid-cols-3 gap-3">
        {KEYS.map((k) => (
          <button
            key={k}
            type="button"
            aria-label={k === "delete" ? "Obriši cifru cene" : k === "," ? "Zarez" : undefined}
            onClick={() => press(k)}
            className={key}
          >
            {k === "delete" ? <Delete className="size-8" /> : k}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onDone}
        className="min-h-[72px] w-full rounded-xl bg-[var(--wb-accent)] text-xl font-semibold text-[var(--wb-on-accent)]"
      >
        Gotovo
      </button>
    </div>
  );
}
