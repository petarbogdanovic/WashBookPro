export const MAX_AMOUNT = 10_000_000;

// "16.500", "16500" and "16500,50" as typed in Serbia; a dot before one or two
// digits is read as a decimal separator. null for anything else or out of range.
export function parseAmount(text: string): number | null {
  const value = text.replace(/\s/g, "");
  let normalized: string;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(value)) normalized = value.replace(/\./g, "").replace(",", ".");
  else if (/^\d+([.,]\d{1,2})?$/.test(value)) normalized = value.replace(",", ".");
  else return null;
  const amount = Number(normalized);
  return amount <= MAX_AMOUNT ? amount : null;
}

export const amountText = (amount: number) => String(amount).replace(".", ",");

// In paras, so that 0,1 + 0,2 does not leave a shortage behind.
export const difference = (counted: number, ...expected: number[]) =>
  (Math.round(counted * 100) - expected.reduce((sum, e) => sum + Math.round(e * 100), 0)) / 100;
