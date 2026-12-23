// Serbian: the singular after 1, 21, 31…, but not after 11. "pranje" and "put"
// take the same other form for 2-4 and for 5 and more ("pranja", "puta").
export const plural = (n: number, one: string, other: string) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : other}`;
