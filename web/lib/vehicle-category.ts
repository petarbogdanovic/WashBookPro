// Services store the category as a code; a category the owner typed is shown as typed.
const LABELS: Record<string, string> = { Car: "Automobil", SUV: "SUV", Van: "Kombi" };

export const VEHICLE_CATEGORY_CODES = Object.keys(LABELS);

export const vehicleCategoryLabel = (category: string): string => LABELS[category] ?? category;
