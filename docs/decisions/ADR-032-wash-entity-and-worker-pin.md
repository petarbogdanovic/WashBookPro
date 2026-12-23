# ADR-032 — Pranje kao poseban entitet, PIN radnika i audit log

**Status:** Prihvaćeno
**Datum:** 2026-12-22
**Autor:** Petar Bogdanović
**Odnos prema drugim ADR-ima:** dopunjuje ADR-014 (mašina stanja rezervacije) i
ADR-016 (terminal).

## Kontekst

Plan razvoja (Sprint A2) traži evidenciju svakog pranja: tablica, usluga, cena,
način plaćanja i radnik, uz storno umesto brisanja i audit log. U kodu danas
postoji samo `Reservation`:

- walk-in traži ime, telefon i email, pa unos ne može da traje ispod 20 sekundi;
- prihod se računa iz trenutne cene usluge, pa promena cenovnika menja istoriju;
- ne zna se koji radnik je prao;
- walk-in se odbija sa 409 kad je boks po rasporedu zauzet, iako vozilo stvarno
  stoji u boksu.

Tablet na perionici deli više radnika.

## Odluka

### 1. `Wash` je nov entitet, `Reservation` ostaje plan termina

`Wash` (`ITenantScoped`) čuva: tablicu, uslugu, boks, radnika koji je počeo i
radnika koji je naplatio, vreme početka i kraja, cenu iz cenovnika, naplaćenu
cenu, razlog niže cene, način plaćanja (keš ili kartica) i podatke o stornu
(vreme, razlog, ko). Veza sa rezervacijom je opciona.

- **Početak:** tablica, usluga, boks i radnik (PIN). Podaci o kupcu se ne traže.
- **Kraj:** „Gotovo i naplaćeno“, način plaćanja i cena.
- Cena iz cenovnika se snima na početku. Naplaćena cena niža od nje traži razlog,
  viša ne traži.
- Pranje se ne briše. Storno traži razlog.
- Unos pranja se ne odbija zato što je boks zauzet po rasporedu. Pranje je
  činjenica, a raspored je plan.
- ID pranja pravi tablet, pa ponovljen zahtev ne pravi duplikat.
- Pranje ima jednu osnovnu uslugu. Podusluge su u `docs/ideje.md`.
  Izmena 2026-12-23 (Sprint A3): kad pranje kreće iz rezervacije, osnovna usluga je uvek
  rezervisana i radnik je ne menja. Dok pranje nije naplaćeno, radnik uz PIN može da doda
  usluge iz cenovnika. Svaka dodata usluga čuva cenu, radnika i vreme u posebnoj tabeli, a
  cenovna cena pranja je zbir. Dodata usluga se ne briše: ako kupac odustane ili želi drugu
  uslugu umesto rezervisane, radnik pri naplati snižava cenu uz razlog.

### 2. Veza sa rezervacijom

- Početak pranja iz rezervacije prebacuje rezervaciju u `InProgress`, a kraj u
  `Completed`, u istoj transakciji. Storno vraća rezervaciju u `Confirmed`.
- `PATCH /reservations/{id}/status` više ne može da postavi `InProgress` ni
  `Completed`, jer bi se tako zaobišla naplata.
- Nov status `NoShow = 5` („nije došao“) oslobađa termin, isto kao `Cancelled`.
- **Online rezervacija je odmah `Confirmed`.** Mejl potvrde se šalje odmah, pa
  status mora da mu odgovara. `Pending` ostaje u enumu zbog postojećih podataka.
- Dvostruka rezervacija se sprečava zaključavanjem reda boksa u transakciji
  (`SELECT … FOR UPDATE` na `Bays`), pa provera i upis više nisu odvojeni.

### 3. Radnik i PIN

- Nov entitet `Worker` (`ITenantScoped`): ime, heš PIN-a, aktivan, broj
  pogrešnih pokušaja i vreme zaključavanja. Radnik nije `User` i nema email.
- Tablet je prijavljen postojećim nalogom sa ulogom `Worker`. Radnik bira svoj
  krug i kuca PIN od 4 cifre, a `POST /terminal/session` vraća kratkotrajan token
  sa claim-om `worker_id`.
- Radnik na pranju se uzima samo iz tokena, nikad iz tela zahteva.
- Posle 5 pogrešnih pokušaja radnik je zaključan 5 minuta.
  Izmena 2026-12-23: od Sprinta A4 svako sledeće zaključavanje traje duže (5 min, 15 min,
  1 h), a brojač zaključavanja se ne briše istekom vremena. Traži novu kolonu.
  Dopuna 2026-12-23 (odobrio Petar): radnik se zaključava i posle ukupno 15 pogrešnih
  pokušaja, iako je između njih bilo ispravnih prijava. Ispravan PIN briše samo niz od 5.
  Zbirni broj se briše kada vlasnik postavi nov PIN, kada se radnik zaključa, ili uz
  ispravan PIN ako je od poslednje greške prošlo bar 24 h.
- Tablet odjavljuje radnika posle 2 minuta mirovanja.
- Radnike i PIN-ove uređuje samo vlasnik. Prikazuju se svi aktivni radnici, bez
  rasporeda smena.

### 4. Audit log

`AuditLog` (`ITenantScoped`): ko (radnik ili korisnik), šta, nad kojim zapisom,
kada, stara i nova vrednost, razlog. Upisuje se u istoj transakciji kao i sama
promena. API nema izmenu ni brisanje zapisa.

### 5. Terminal

Svetla i tamna tema biraju se dugmetom i pamte na uređaju; podrazumevana je
svetla. Prikaz se menja po danima, a prošli dani su samo za pregled.

## Razmatrane opcije

**Proširiti `Reservation`.** Odbijeno. Boks bi bio zauzet bez dodatne logike, ali
`CustomerId` bi morao da postane nullable, provera konflikta bi morala da se
zaobiđe za walk-in, a otkazana rezervacija i stornirano pranje bi delili isti
status. Izmene bi išle u najosetljiviji deo koda (zakazivanje).

**PIN na nalogu `User`.** Odbijeno. `User` zahteva jedinstven email i lozinku
(ADR-031), a radnici na perionici ih nemaju.

**PIN jednom po smeni.** Odbijeno. Sva pranja bi išla na onoga ko se prvi prijavio.

## Posledice

- Migracije samo dodaju tabele; postojeće kolone se ne menjaju.
- Pranje bez rezervacije koje je u toku mora da zauzme boks za online termine.
  To se radi u Sprintu A3, zajedno sa radnim vremenom po danima.
- Prihod i dnevni presek od Sprinta A3 računaju se iz `Wash`, ne iz `Reservation`.
- ANPR (faza C) uparuje tablice sa `Wash`.
- Kad dođu lokacije (ADR-031, posle pilota), `LocationId` dobijaju i `Wash` i
  `Worker`.
- Aplikacija ne može da spreči radnika da kolegi kaže svoj PIN. Vlasnik to vidi u
  preseku po radniku.
