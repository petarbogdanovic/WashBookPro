"use client";

import Link from "next/link";
import { useTenant } from "@/lib/useTenant";
import { privacySections } from "./privacyText";

export function PrivacyNotice({ slug }: { slug: string }) {
  const { tenant, failed, retry } = useTenant(slug);

  return (
    <div className="min-h-screen bg-[var(--wb-bg)] px-4 py-8 text-[var(--wb-fg)]">
      <main className="mx-auto max-w-xl space-y-6">
        <h1 className="text-xl font-bold">Obaveštenje o podacima o ličnosti</h1>

        {failed ? (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-[var(--wb-danger)]">
              Greška pri učitavanju obaveštenja. Pokušajte ponovo.
            </p>
            <button
              type="button"
              onClick={retry}
              className="min-h-11 rounded-xl border border-[var(--wb-border)] px-4 text-sm font-semibold"
            >
              Pokušaj ponovo
            </button>
          </div>
        ) : !tenant ? (
          <p className="text-sm text-[var(--wb-muted)]">Učitavanje…</p>
        ) : (
          privacySections(tenant).map((section) => (
            <section key={section.title} className="space-y-1">
              <h2 className="font-semibold">{section.title}</h2>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph} className="text-sm break-words">
                  {paragraph}
                </p>
              ))}
            </section>
          ))
        )}

        <Link
          href={`/book/${slug}`}
          className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--wb-accent)] hover:underline"
        >
          ← Nazad na rezervaciju
        </Link>
      </main>
    </div>
  );
}
