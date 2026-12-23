// DRAFT, waiting for legal review. Every customer-facing sentence of the notice
// is here; do not add facts (retention periods, company data) without a source.

export interface PrivacySection {
  title: string;
  paragraphs: string[];
}

export function privacySections(wash: { name: string; address: string | null; phone: string | null }): PrivacySection[] {
  return [
    {
      title: "Ko je odgovoran za Vaše podatke",
      paragraphs: [
        wash.name,
        ...(wash.address ? [`Adresa: ${wash.address}`] : []),
        ...(wash.phone ? [`Telefon: ${wash.phone}`] : []),
      ],
    },
    {
      title: "Koji podaci se čuvaju",
      paragraphs: ["Ime i prezime, broj telefona, email adresa, registarska tablica i napomena koju upišete."],
    },
    {
      title: "Zašto",
      paragraphs: ["Da bi Vaš termin bio rezervisan i da bi perionica znala ko dolazi."],
    },
    {
      title: "Ko obrađuje podatke",
      paragraphs: [
        "WashBook, kao obrađivač: održava sistem za rezervacije za račun perionice.",
        "Servis za slanje emaila, koji šalje potvrdu rezervacije.",
      ],
    },
    {
      title: "Kako da tražite brisanje",
      paragraphs: [wash.phone ? `Pozovite perionicu na ${wash.phone}.` : "Obratite se perionici."],
    },
  ];
}
