import { brandColorOrNull, readableTextOn } from "@/lib/brand";
import { BrandLogo } from "./BrandLogo";

interface Props {
  name: string;
  logoSrc: string | null;
  color: string | null | undefined;
  // The page heading on the public page, plain text in a preview.
  as?: "h1" | "p";
}

// Logo and name on the wash's color. The only place that color fills an area.
export function BrandBand({ name, logoSrc, color, as: Name = "p" }: Props) {
  const background = brandColorOrNull(color);
  return (
    <div
      data-testid="brand-band"
      style={background ? { backgroundColor: background, color: readableTextOn(background) } : undefined}
      className={`flex items-center gap-3 px-4 py-3 ${background ? "" : "text-[var(--wb-fg)]"}`}
    >
      <BrandLogo src={logoSrc} name={name} className="size-12" />
      <Name className="min-w-0 text-xl leading-tight font-bold break-words">{name}</Name>
    </div>
  );
}
