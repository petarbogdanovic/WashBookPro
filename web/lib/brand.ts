// The wash's own color, used only as a background or stripe of its header.

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

// The API may send anything or nothing; only a full "#RRGGBB" is used.
export const brandColorOrNull = (value: string | null | undefined): string | null =>
  value && HEX_COLOR.test(value) ? value : null;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

// White or navy, whichever reads better. A few middle tones reach 4.5:1 with
// neither, and black covers those.
export function readableTextOn(background: string): string {
  const [best] = ["#FFFFFF", "#0A0E27"].sort((a, b) => contrast(b, background) - contrast(a, background));
  return contrast(best, background) >= 4.5 ? best : "#000000";
}

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, 2)
    .map((word) => [...word][0].toLocaleUpperCase("sr-Latn-RS"))
    .join("");
