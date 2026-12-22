export const PAYMENT = ["Keš", "Kartica"];

export const formatRsd = (amount: number) => `${amount.toLocaleString("sr-Latn-RS")} RSD`;

// The price as typed ("1500,5"), with the thousands separator and the decimals kept.
export function formatPriceText(price: string): string {
  const [whole, decimals] = price.split(",");
  const grouped = Number(whole || "0").toLocaleString("sr-Latn-RS");
  return decimals === undefined ? grouped : `${grouped},${decimals}`;
}
