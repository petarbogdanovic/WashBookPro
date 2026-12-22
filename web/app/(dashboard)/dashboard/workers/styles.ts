export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--wb-accent-text)]";

const button = `${focusRing} inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors disabled:opacity-50`;

export const primaryButton = `${button} bg-[var(--wb-accent)] text-[var(--wb-on-accent)]`;
export const secondaryButton = `${button} border border-[var(--wb-border-strong)] bg-[var(--wb-surface)] text-[var(--wb-fg)] hover:bg-[var(--wb-surface-muted)]`;
export const dangerButton = `${button} bg-[var(--wb-danger)] text-[var(--wb-on-danger)]`;
