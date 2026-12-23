import { secondaryButton } from "@/app/(dashboard)/dashboard/workers/styles";

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="space-y-3">
      <p role="alert" className="text-sm text-[var(--wb-danger)]">
        {message}
      </p>
      <button type="button" className={secondaryButton} onClick={onRetry}>
        Pokušaj ponovo
      </button>
    </div>
  );
}
