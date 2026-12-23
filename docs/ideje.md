# Ideje

Mesto za nove ideje koje nisu u planu (`docs/plan/WashBook-Plan-razvoja.md`).
Ideja se ovde upisuje, a ne u kod ni u plan. Lista se pregleda jednom mesečno;
ideja ulazi u plan samo Petrovom odlukom.

Format: datum, ideja u jednoj rečenici, zašto bi bila korisna.

---

## Lista

- **2026-12-22, podusluge:** usluga ima dodatke koji se čekiraju (vosak, usisavanje) i
  sabiraju na osnovnu cenu. Tačnija statistika i cena koju kupac vidi unapred. Od Sprinta
  A3 radnik na pranje dodaje celu uslugu iz cenovnika (ADR-032).
- **2026-12-22, raspored smena:** vlasnik u dashboardu označi ko kog dana radi, a terminal
  prikazuje samo te radnike. Manje krugova na ekranu i teža zloupotreba tuđeg PIN-a. Prvi
  kandidat ako pilot pokaže da PIN i presek po radniku nisu dovoljni.
- **2026-12-22, NFC kartica umesto PIN-a:** radnik prisloni karticu na tablet. Brži unos od
  PIN-a. Proveriti podršku tableta i browsera.
- **2026-12-22, otkazivanje linkom iz mejla:** kupac sam otkaže termin, bez poziva. Manje
  telefoniranja i manje nedolazaka.
- **2026-12-22, raniji prag za zajedničku platformu:** Petar predlaže 6–7 perionica umesto
  20–30 iz plana (ADR-029). Odluka se donosi tek kad ih bude 6; do tada važi plan.
- **2026-12-23, neradni datumi:** vlasnik označi pojedinačan datum (praznik, godišnji) kao zatvoren.
  U A3 postoji samo radno vreme po danima u nedelji, pa se za praznik dan privremeno zatvara.
- **2026-12-23, redizajn sajta (početna strana):** ceo sajt se radi iznova, za vlasnike perionica.
  Nije prioritet za pilot, jer kupci dolaze preko QR koda i linka pravo na zakazivanje.
  Petar je izabrao dizajn „B2 — Jedan dan, življe“
  (https://claude.ai/code/artifact/34f36a61-3777-4247-951e-ef909bc2f582). Sajt ide na `washbook.tech`,
  a aplikacija ostaje na `app.washbook.tech`. Odobrene izmene teksta: bez dela o firmama i
  flotama, bez „Rezerviši pranje“ za vozače, kamera samo kao „uskoro“, cena po lokaciji, telefon i email
  umesto forme. Još treba: fotografije i dozvola za izmenu u `infra/` za novi domen.

## Pregledi

| Datum pregleda | Odluka |
|---|---|
| 2026-12-22 | Pet ideja iz planiranja MVP-a upisano; nijedna ne ulazi u MVP |
