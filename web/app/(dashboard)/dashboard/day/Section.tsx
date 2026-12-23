import { useId } from "react";

export const card = "rounded-xl border border-[var(--wb-border)] bg-[var(--wb-surface)]";
export const eyebrow = "font-mono text-xs uppercase tracking-wider text-[var(--wb-muted)]";

export function Section({ title, children, id }: { title: string; children: React.ReactNode; id?: string }) {
  const titleId = useId();
  return (
    <section id={id} aria-labelledby={titleId} className={`${card} min-w-0 space-y-3 p-4`}>
      <h2 id={titleId} className="font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}
