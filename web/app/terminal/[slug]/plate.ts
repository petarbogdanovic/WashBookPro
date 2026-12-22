// Mirrors the server rule (PlateNumber.cs): Latin letters and digits, 2 to 16;
// spaces and dashes are dropped.
export function normalizePlate(input: string): string {
  return input.normalize("NFC").replace(/[\s\p{Pd}]/gu, "").toUpperCase();
}

const NOT_LATIN = "Unesite tablicu latinicom.";
const INVALID = "Unesite ispravnu tablicu (od 2 do 16 slova i cifara).";

// Wrong characters can be reported while typing; a short plate only when done.
export function plateError(input: string, done: boolean): string | null {
  const plate = normalizePlate(input);
  if ([...plate].some((c) => /\p{L}/u.test(c) && !/[A-Za-z\u00C0-\u024F]/.test(c))) return NOT_LATIN;
  if (/[^\p{L}0-9]/u.test(plate) || plate.length > 16) return INVALID;
  return done && plate.length < 2 ? INVALID : null;
}
