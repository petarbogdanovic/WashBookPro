import { formatRsd } from "@/app/terminal/[slug]/money";

// Counted minus expected, in words.
export function verdict(diff: number): { text: string; className: string; frame: string } {
  if (diff === 0) {
    return { text: "Slaže se", className: "text-[var(--wb-success)]", frame: "border-[var(--wb-success)] bg-[var(--wb-success)]/10" };
  }
  return diff < 0
    ? {
        text: `Manjak ${formatRsd(-diff)}`,
        className: "text-[var(--wb-danger)]",
        frame: "border-[var(--wb-danger)] bg-[var(--wb-danger)]/10",
      }
    : {
        text: `Višak ${formatRsd(diff)}`,
        className: "text-[var(--wb-warning)]",
        frame: "border-[var(--wb-warning)] bg-[var(--wb-warning)]/10",
      };
}
