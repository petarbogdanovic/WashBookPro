# ADR-031 — Model vlasnika i perionica (tenant = firma, perionice = lokacije) i jedinstven email osoblja

**Status:** Prihvaćeno
**Datum:** 2026-11-12
**Autor:** Petar Bogdanović
**Odnos prema drugim ADR-ima:** dopunjuje ADR-008. Tenant je firma, kako je
ADR-008 i nameravao, a ovaj ADR uvodi lokacije unutar firme.

## Kontekst

### Zahtev

Jedan vlasnik može imati jednu ili više perionica, a platforma ima više
vlasnika. Pretplata se plaća po lokaciji (plan razvoja, poglavlje 2). Podaci
jednog vlasnika ne smeju biti vidljivi drugom vlasniku.

### Šta je danas u kodu (provereno 2026-11-12)

**Tenant je jedna perionica, a ne firma vlasnika.** `Tenant` ima `Name`,
`Slug`, `Address`, `Phone`, `OpeningTime` i `ClosingTime`
(`Modules/Tenants/Entities/Tenant.cs`). Slug je adresa javne stranice
`/book/[slug]`, a radno vreme se koristi u algoritmu dostupnosti
(`ReservationsController.cs:67-70`). Koncept lokacije ne postoji. Jedini trag je
komentar `TODO … multi-location features` u `Tenant.cs:11`.

**Korisnik pripada tačno jednom tenantu:**

- `User.TenantId` je non-null (`User.cs:8`). `User.Role` je string, `"Owner"` ili
  `"Worker"` (`User.cs:14`).
- JWT nosi `sub`, `tenant_id` i `role` (`AuthService.cs:63-65`).
- `HttpContextTenantContext` čita samo `tenant_id`.
- Globalni filter (`AppDbContext.cs:88`) je `e.TenantId == _tenantContext.TenantId`
  na pet entiteta: `User`, `Bay`, `Service`, `Customer` i `Reservation`.
- Strani ključevi `Reservation` → `Bay` / `Service` / `Customer` su jednostavni,
  samo po `Id`. Baza zato ne garantuje da rezervacija i njen bay, servis i kupac
  pripadaju istom tenantu. To se danas proverava samo u aplikaciji (revizija
  `IgnoreQueryFilters()`, nalaz T4).

**Dokumentacija i kod se ne slažu.** ADR-008 (2026-04-21) kao čest slučaj
navodi „vlasnik perionica: jedna organizacija, više perionica unutar nje”.
Namera je bila tenant = firma, a implementacija je napravila tenant = perionica.
Danas vlasnik sa dve perionice mora imati dva tenanta i dva naloga.

### Nalaz T2 (revizija `IgnoreQueryFilters()`, 2026-11-12)

Jedinstveni indeks na `Users` je `(TenantId, Email)`, a login traži korisnika po
emailu kroz sve tenante (`SingleOrDefaultAsync`). Isti email u dva tenanta je
dozvoljen u bazi, ali obara login sa 500.

## Razmatrane opcije

**A) Tenant = firma vlasnika, perionice su lokacije unutar tenanta.** Izabrano.

**B) Tenant = perionica, a korisnik je vezan preko tabele `UserTenant`
(`UserId`, `TenantId`, `Role`).** Odbijeno. Bilo bi manje posla (oko nedelju
dana, bez izmena u rezervacijama), ali:

- Firma vlasnika ne bi postojala u modelu.
- Zbirni pregled vlasnika (kasa, dnevni izveštaj, ANPR za više perionica) morao
  bi da ide preko granice tenanta, sa `IgnoreQueryFilters()` u autorizovanom
  toku. Revizija T3 je upravo to označila kao odstupanje.
- Isti vozač bi bio različit kupac u svakoj perionici istog vlasnika.
- Login bi postao dvokoračan (izbor perionice).

## Odluka

### 1. Model

- **Novi entitet `Location`** (`ITenantScoped`): `Id`, `TenantId`, `Name`,
  `Slug` (globalno jedinstven, javni URL), `Address`, `Phone`, `OpeningTime`,
  `ClosingTime`, `IsActive`.
- **`Tenant` postaje firma** i zadržava `Name` i `IsActive`. Polja perionice
  prelaze na `Location` (vidi „Migracija”).
- **`Bay` dobija `LocationId`.**
- **`Reservation` dobija `LocationId`.** To je denormalizacija preko `Bay`,
  potrebna za izveštaje, kasu i ANPR po lokaciji.
- **`Service` ostaje po tenantu (firmi), bez `LocationId`.** Ista ponuda i cene
  važe na svim lokacijama firme. Ako zatreba da se cene razlikuju po lokaciji,
  kasnije se uvodi tabela `LocationServicePrice` (`LocationId`, `ServiceId`,
  `PriceRsd`), a cena iz `Service` ostaje podrazumevana.
- **`Customer` ostaje po tenantu (firmi).** Isti vozač je jedan kupac u svim
  perionicama istog vlasnika.
- **`User` zadržava `TenantId` i `Role` i dobija `LocationId` (nullable).**
  Owner ima `null`, što znači sve lokacije firme. **Radnik mora imati
  lokaciju.** To garantuje baza:
  `CHECK ("Role" <> 'Worker' OR "LocationId" IS NOT NULL)`. Ako se pojavi radnik
  koji radi na više lokacija iste firme, uvodi se tabela `UserLocation`.

### 2. Doslednost u bazi: kompozitni strani ključevi

Svaka denormalizovana veza mora biti zaštićena u bazi, a ne samo u aplikaciji.

| Veza | Kompozitni FK | Potreban ključ na cilju |
|---|---|---|
| Rezervacija i bay na istoj lokaciji | `Reservations(BayId, LocationId)` → `Bays(Id, LocationId)` | jedinstven ključ `Bays(Id, LocationId)` |
| Rezervacija i lokacija u istom tenantu | `Reservations(LocationId, TenantId)` → `Locations(Id, TenantId)` | jedinstven ključ `Locations(Id, TenantId)` |
| Bay i lokacija u istom tenantu | `Bays(LocationId, TenantId)` → `Locations(Id, TenantId)` | isto |
| Rezervacija i servis u istom tenantu | `Reservations(ServiceId, TenantId)` → `Services(Id, TenantId)` | jedinstven ključ `Services(Id, TenantId)` |
| Rezervacija i kupac u istom tenantu | `Reservations(CustomerId, TenantId)` → `Customers(Id, TenantId)` | jedinstven ključ `Customers(Id, TenantId)` |
| Radnik i lokacija u istom tenantu | `Users(LocationId, TenantId)` → `Locations(Id, TenantId)` | isto |

Napomene:

- Lanac `Reservation` → `Bay` → `Location` → `Tenant` sa ovim ključevima
  garantuje da rezervacija, njen bay i lokacija pripadaju istom tenantu. Tako se
  u bazi zatvara i nalaz T4 iz revizije.
- **Osnovni način:** kompozitni FK-ovi su modelovani u EF Core-u
  (`HasAlternateKey` na cilju, `HasForeignKey(…)` + `HasPrincipalKey(…)` na
  izvoru) i zamenjuju današnje jednostavne FK-ove.
- **Dozvoljena alternativa:** EF Core može da pravi probleme kad se ista kolona
  (npr. `Reservations.TenantId` ili `LocationId`) pojavljuje u više FK-ova. Tada
  je dozvoljeno sledeće:
  - kompozitni FK-ovi i jedinstveni ključevi na cilju prave se samo kroz
    `migrationBuilder.Sql(…)`, sa odgovarajućim `DROP` u `Down()`;
  - EF model zadržava jednostavne FK-ove po `Id`.

  Razlog izbora alternative se upisuje u opis migracije.
- U oba slučaja su testovi iz tačke 7 koji očekuju `23503` obavezni. Oni
  dokazuju da garancija postoji u bazi, bez obzira na to kako je napravljena.
- `Users.LocationId` je nullable. PostgreSQL (`MATCH SIMPLE`) ne proverava FK kad
  je neka kolona `null`, pa Owner bez lokacije prolazi. Za radnika `null` nije
  moguć zbog `CHECK` ograničenja iz tačke 1.
- Posledica: bay ne može da pređe na drugu lokaciju dok ima rezervacije. Novi bay
  na drugoj lokaciji je novi zapis, a to je prihvatljivo.

### 3. JWT i izbor lokacije

- `tenant_id` ostaje i i dalje je granica izolacije između vlasnika.
- Radnik dobija claim `location_id` i radi samo na toj lokaciji. Parametar za
  izbor lokacije se kod radnika ignoriše ili odbija.
- **Owner bira lokaciju po zahtevu, bez novog tokena.** Backend pri svakom
  zahtevu proverava da izabrana lokacija pripada tenantu iz tokena. Tuđa lokacija
  vraća 404, bez podataka. Da li se lokacija prenosi kao parametar ili heder,
  odlučuje se u planu sprinta.

### 4. Login

Ostaje jednokoračan, kao danas. Korisnik pripada jednom tenantu.

### 5. Globalni query filter i `ILocationContext`

Filter po `TenantId` se ne menja. Ograničenje po lokaciji nije izolacija između
vlasnika, nego autorizacija unutar firme. Rešava se servisom `ILocationContext`
i eksplicitnim uslovom u upitima nad `Bay` i `Reservation`.

`ILocationContext` radi ovako:

- **Radnik:** lokacija iz claim-a `location_id`. Ako radnik nema lokaciju (nema
  claim-a ili je vrednost neispravna), `ILocationContext` **baca grešku**. Nikad
  ne vraća „sve lokacije”.
- **Owner:** izabrana lokacija, proverena u tenantu, ili „sve lokacije firme” kad
  izbora nema.

Javni booking razrešava slug lokacije u par `(TenantId, LocationId)`:
`ResolveTenantAsync` postaje `ResolveLocationAsync`.

### 6. Migracija postojećih podataka

1. **Provera pre migracije:** svaka rezervacija ima `TenantId` jednak tenantu
   svog bay-a, servisa i kupca. Ako postoji odstupanje, migracija staje.
2. Napraviti `Locations` i za svaki postojeći `Tenant` upisati jednu lokaciju sa
   njegovim `Name`, `Slug`, `Address`, `Phone` i radnim vremenom.
3. Popuniti `LocationId` na `Bay` i `Reservation` lokacijom njihovog tenanta, a
   na `User` za radnike. Kolone na `Bay` i `Reservation` posle toga postaju
   non-null. Zatim se dodaje `CHECK` za radnike.
4. Dodati jedinstvene ključeve i kompozitne FK-ove iz tačke 2, pa ukloniti stare
   jednostavne FK-ove, ili ih zadržati ako se koristi dozvoljena alternativa.
5. Polja perionice na `Tenant` (`Slug`, `Address`, `Phone`, radno vreme) ostaju
   kao nullable i ne koriste se. Brisanje ide u posebnu, kasniju migraciju, koja
   po CLAUDE.md traži posebno odobrenje.
6. Javni URL `/book/[slug]` se ne menja, jer slug lokacije je stari slug tenanta.

### 7. Testovi (obavezni deo implementacije)

**Izolacija lokacija za radnika.** Radnik lokacije 1 ne vidi i ne menja ništa na
lokaciji 2:

- `GET /reservations` ne sadrži rezervacije lokacije 2.
- `PATCH /reservations/{id}/status` i `DELETE` nad rezervacijom lokacije 2 vraćaju
  404, a zapis ostaje nepromenjen.
- Walk-in sa bay-em lokacije 2 se odbija i ništa se ne kreira.
- Parametar za izbor lokacije ne može da prebaci radnika na lokaciju 2.

**Radnik bez lokacije:**

- Kreiranje radnika bez lokacije pada u bazi (`23514`, `CHECK`).
- `ILocationContext` za radnika bez lokacije baca grešku. Endpoint ne vraća
  podatke ni jedne lokacije.

**Owner i tuđa lokacija:**

- Owner ne može da izabere lokaciju drugog tenanta: 404 i nema podataka.
- Pozitivna kontrola: owner bira svoju lokaciju 2 i vidi samo nju.

**Javni booking:** slug lokacije 1 sa bay-em lokacije 2 se odbija.

**Baza:** kompozitni FK odbija rezervaciju čiji bay pripada drugoj lokaciji, i
rezervaciju čiji servis ili kupac pripada drugom tenantu (`23503`).

Postojeći testovi izolacije tenanta (`TenantIsolation*`, 23 slučaja) moraju i
dalje da prolaze bez slabljenja.

### 8. Email osoblja (T2), samostalan zadatak pre lokacija

Email osoblja je **globalno jedinstven**. Ovo važi i posle lokacija, jer
korisnik pripada jednom tenantu.

- **Normalizacija:** `Trim()` + `ToLowerInvariant()` pri upisu (`TenantBootstrap`,
  dev seed) i pri loginu (`AuthService.LoginAsync`).
- **Migracija:** prvo `UPDATE "Users" SET "Email" = lower(trim("Email"))`, zatim
  zamena indeksa `(TenantId, Email)` unique indeksom na `Email` i
  `CHECK ("Email" = lower(btrim("Email")))` preko `HasCheckConstraint`. `CHECK`
  postoji zato što običan unique indeks razlikuje velika i mala slova. Bez njega
  bi upis mimo aplikacije (`OWNER@x.rs` pored `owner@x.rs`) prošao. `Down()` vraća
  stari indeks i uklanja `CHECK`.
- **Login:** `SingleOrDefaultAsync` ostaje, a sada ga podržava garancija iz baze.
- **Provera u `TenantBootstrap`** ostaje, radi jasne poruke `EmailAlreadyExists`.
- **Testovi:** isti email u drugom tenantu daje `23505`. Upis varijante sa
  velikim slovima mimo aplikacije daje `23514` (`CHECK`). Bootstrap sa varijantom
  sa velikim slovima vraća `EmailAlreadyExists`. Login sa `OWNER@…` uspeva.
- **Provera u dev bazi 2026-11-12:** 2 korisnika, 0 duplikata (tačnih ni posle
  `lower()`), 0 emailova sa velikim slovima. Provera se ponavlja nad produkcionom
  bazom pre primene u A4.

## Obim posla (gruba procena, rad sa agentima)

| Deo | Procena |
|---|---|
| T2 (email) | 1–2 dana, samostalno, pre lokacija |
| Backend lokacija | 3,5–5 dana: `Location`, migracija sa proverom, kompozitnim FK-ovima i `CHECK`-om, `ILocationContext`, booking i availability po lokaciji, walk-in, stats po lokaciji, bootstrap i seed. `Service` se ne dira. |
| Web | 2–3 dana: izbor lokacije za owner-a, terminal vezan za lokaciju radnika. Javni booking se ne menja. |
| Testovi | 2–2,5 dana: dopuna postojećih testova sa `LocationId`, plus testovi iz tačke 7 |
| **Ukupno za lokacije** | **8–10 radnih dana** |

## Otvorena pitanja

1. **Slug firme (`Tenant.Slug`) za buduće subdomene vlasnika:** odloženo, ne
   blokira implementaciju. Do odluke kolona ostaje kao nullable i ne koristi se.
2. **Kako owner bira lokaciju:** rešeno u tački 3 (provera po zahtevu, bez novog
   tokena). Da li je to parametar ili heder, odlučuje se u planu sprinta.
3. **Kada brisati stara polja perionice sa `Tenant`:** posebna migracija, uz
   odobrenje.

## Posledice

- ADR-008 dobija napomenu „Dopunjeno ADR-031”. Njegova odluka (jedan tenant po
  korisniku, jednokoračan login) ostaje na snazi.
- Granica izolacije između vlasnika je tenant (firma). Odnos lokacija unutar
  firme je stvar autorizacije, testirane zasebno (tačka 7).
- Doslednost veza tenant, lokacija, bay, rezervacija, servis i kupac, kao i
  obavezna lokacija radnika, garantuje baza (tačke 1 i 2), a ne samo aplikacija.
- Pretplata po lokaciji: jedan aktivan red u `Locations` je jedna lokacija koja se
  naplaćuje.
- Jedna osoba ne može biti osoblje kod dva vlasnika sa istim emailom (T2).
