# PROJECT_STATE.md — WashBookPro

**Poslednje ažuriranje:** 2026-12-24
**Aktivan developer:** Solo (Petar Bogdanović)
**Trenutna faza:** Faza A. A2, A3 i A4 su spojeni (PR #3–#8). Nov raspored
pregleda dana je na grani `sprint/A4-pregled-dana`. Testovi 2026-12-23: backend 841/841. U kodu
posle nje nema više zadataka do Kapije A → B; ostaju server, DNS, Resend, backup van servera, dogovor i razgovori.
Sprintovi A2, A3 i A4 su odobreni da idu jedan za drugim (Petar, 2026-12-22).
Cilj je Kapija A → B do 10. januara 2027.

Odluke od 2026-12-22:
1. Lokacije (ADR-031) idu posle pilota.
2. T1 i T3–T8 idu posle pilota.
3. Blokira pilot: isticanje tokena na terminalu i dvostruka rezervacija (A2), nalazi D i I
   (A2), B i `undefined` na zakazivanju (A3), adresa primaoca u Resend logu (A4).
4. Nov nalaz: posle isteka tokena (15 min) terminal ne osvežava token, jer ga prosleđuje
   ručno (`TerminalView.tsx:39, 60, 74`, `web/lib/api.ts:43`). Rešava se u A2, Gate 1.
5. Nov nalaz: provera i upis rezervacije nisu u transakciji
   (`ReservationsController.cs:386-429`). Rešava se u A2, Gate 2.

> **Jedini važeći plan je `docs/plan/WashBook-Plan-razvoja.md`** (ADR-029).
> Ovaj dokument prati samo trenutno stanje, otvorene nalaze i sledeći korak.
> Pravila rada su u `CLAUDE.md`. Nove ideje idu u `docs/ideje.md`.

---

## Trenutno stanje

Postoji: javna stranica za zakazivanje `/book/[slug]`, terminal za radnika
`/terminal/[slug]` (dan po kolonama, početak, naplata i ispravka pranja uz PIN, „Nije došao“,
zakazivanje telefonom), dashboard vlasnika (rezervacije, kalendar, boksovi, usluge, radnici,
statistika), customer auth i
profil, landing stranica i HTML email potvrde (Resend).

- **Dev tenant:** slug `dev-wash`, ID `80b059d6-c10f-47a6-8296-797009d5aa3d`
- **Testovi:** `backend/tests/WashBookPro.Api.Tests` (xUnit v3 + Testcontainers,
  ADR-027), 487 testova (2026-12-22). CI ih pokreće na svaki PR ka `main` i push na `main`.
  Web: Playwright, 126 testova u `web/e2e`, pokreću se lokalno.
- **Logovi (dev):** Serilog → konzola + Seq (`http://localhost:5380`, bez lozinke,
  samo localhost). Svaki log nosi `RequestId`, a za prijavljene i `TenantId`/`UserId`.
- **Rate limit:** `POST /reservations` 6 / 15 min po IP; login i registracija
  10 / 15 min po IP; prekoračenje → 429. Vrednosti u `appsettings.json`
  (sekcija `RateLimiting`).
- **Produkcija (kod postoji, server ne):** `infra/docker-compose.prod.yml` sa
  Caddy-jem, migration bundle, komanda `bootstrap-tenant`, uputstvo u
  `infra/README.md`. Nema servera ni DNS-a. Domen: `washbook.tech` (`app.` za
  web, `api.` za API). `backend/Dockerfile` je zakucan na `linux-x64`, što treba
  rešiti ako server bude ARM (Oracle Always Free).

---

## Sprint A1 — stanje stavki

| Stavka iz plana | Stanje |
|---|---|
| Eksplicitna provera `TenantId` u `UpdateStatus` i `CancelReservation` | ✅ Urađeno (`3924047`) |
| UTC normalizacija ulaznih `DateTime` vrednosti | ✅ Urađeno za `startsAt` (`04bf85c`): vrednost bez zone → 400. Ostali ulazi su `DateOnly` |
| `timeZone: 'Europe/Belgrade'` pri formatiranju | ✅ Urađeno. Formatiranje je ispravno od `fe93b3e` (provereno 2026-11-09 u 4 zone). Popravljen pomak dana `±86400000` u `ReservationsView` oko prelaska na letnje/zimsko vreme (Gate 3) |
| `WalkInDialog.tsx` nezavisan od zone browsera | ✅ Urađeno (`fe93b3e`) |
| `[Authorize(Roles = ...)]` na staff endpointima | ✅ Urađeno (`3924047`) |
| Ponovna upotreba `Customer` po telefonu unutar tenanta | ✅ Postoji (`ReservationsController.cs`, pretraga po `Phone` + `TenantId`) |
| Rate limit na javnom `POST /reservations` | ✅ Urađeno (`3b8b4de`), plus login i registracija |
| Sentry na backendu i u Next.js-u | ✅ Urađeno (`b105071`): `Sentry.AspNetCore` + `Sentry.Serilog`, `@sentry/nextjs`, ADR-030 |
| Serilog (`TenantId`, `UserId`, `RequestId`) + Seq u `docker compose` | ✅ Urađeno (`ad69d6e`), Seq samo u dev-u; prod Seq u A4 |
| Health check endpoint | ✅ `/health` proverava bazu, 503 kad baza ne radi (`46cb035`) |
| ADR „Strateški fokus: alat za perionice" | ✅ ADR-029 (`d136dcd`) |
| NU1903 (`Microsoft.OpenApi` 2.0.0) | ✅ `Microsoft.AspNetCore.OpenApi` 10.0.14 → `Microsoft.OpenApi` 2.12.2 (`46cb035`) |
| CS8629 (`ServicesController.Create`) | ✅ 401 bez tenanta u tokenu (`46cb035`) |

## Sprint A1 — plan po gate-ovima

Odobren 2026-11-09. Posle svakog gate-a: pun sadržaj fajlova, provere, Petrovo
odobrenje, commit.

| Gate | Sadržaj | Stanje |
|---|---|---|
| 1 | NU1903, CS8629, `/health` sa proverom baze | ✅ `46cb035` |
| 2 | Rate limit (rezervacije 6/15 min, login 10/15 min po IP) + poruke za 429 u web-u | ✅ `3b8b4de` |
| 3 | Datumi u web-u: pomak dana preko DST-a u `ReservationsView` | ✅ `9d642a5` |
| 4 | Serilog + Seq (dev), bez emaila u logovima | ✅ `ad69d6e` |
| 5 | Sentry (backend + web), ADR-030 „Praćenje grešaka i logovi", Sentry u `CLAUDE.md` External Services | ✅ `b105071` |

Petar potvrdio 2026-12-23: obaveštenje o test grešci je stiglo iz Sentry-ja na mejl.
Ranija napomena za Gate 5: u repou nije zabeleženo da je namerna test greška sa backenda i iz
web-a stigla u Sentry (provera iz odluka ispod). Petar potvrđuje ili se ponavlja uz DSN-ove.

**Gate 5 — odluke koje su već donete (2026-11-09):**
- Sentry nalog: org slug `washbook`, **EU region**, besplatni plan.
- Dva projekta: backend (ASP.NET Core) i web (Next.js). DSN-ovi u `infra/.env`
  (`SENTRY_DSN_BACKEND`, `SENTRY_DSN_WEB`), nikad u repo ni u chat.
- Paketi: `Sentry.AspNetCore` + `Sentry.Serilog` (backend), `@sentry/nextjs` (web).
  Pre pisanja koda proveriti podršku za Next.js 16 u aktuelnoj dokumentaciji.
- Bez DSN-a SDK ne radi ništa (dev radi i bez naloga). `SendDefaultPii = false`.
- **Bez source maps za sada** (traže tajni token pri build-u); uvesti kad zatreba.
- Provera: namerna test greška na backendu i u web-u mora da stigne u Sentry,
  plus `dotnet test`, `pnpm exec tsc --noEmit`, `pnpm build`.
- Sentry plugin za Claude Code (`npx @sentry/agent-plugin install washbook#a177d6dbb6`)
  Petar instalira sam, samo za Claude Code. Plugin pomaže oko projekata i DSN-ova,
  ali Gate 5 i dalje ide po radnom modelu iz `CLAUDE.md` (plan → odobrenje → kod).

Napomene iz Gate 1–4 za kasnije:
- U produkciji (A4) spustiti `Microsoft.EntityFrameworkCore.Database.Command` na
  Warning: svaki `/health` poziv inače loguje `SELECT 1`.
- `ResendEmailService.cs:60` loguje telo Resend greške, koje može sadržati adresu primaoca.
- Lint greške koje postoje od ranije: `<a href="/">` u `app/(auth)/login/page.tsx`,
  `setState` u `useEffect` u `ReservationsView.tsx` (isti obrazac kao nalaz B).
- `pnpm exec` iz Git Bash-a ne radi u ovom okruženju; koristiti PowerShell.

---

## Multi-agent rad (od 2026-11-12)

Pravila su u `CLAUDE.md`, sekcija "Orchestration". Važe samo kad Petar izričito pokrene
sprint ili pilot. Agenti: `backend-dev`, `frontend-dev`, `tester` (sonnet) i `reviewer`
(opus), u `.claude/agents/`. Gate hook (`.claude/hooks/subagent-gate.ps1`) posle rada
agenta pokreće `dotnet build` + `dotnet test` ili `pnpm exec tsc --noEmit`, a rezultat
upisuje u `.claude/state/gate-<agent>.txt`.

- **Prvi zadatak (probni rad):** test izolacije tenanta za `Customers` i `Reservations`:
  čitanje, izmena i brisanje tuđeg zapisa po ID-ju, plus provera da `IgnoreQueryFilters()`
  koriste samo javni endpointi preko sluga. Plan odobren 2026-11-12 (ispod).

## Probni sprint `pilot-tenant-isolation` — plan po gate-ovima

Petar je odobrio plan 2026-11-12. Sprint je počeo 2026-11-12 na grani
`sprint/pilot-tenant-isolation`. Petar je na početku potvrdio regresioni test
„token iz A + `?tenantSlug=<B>`".

**Početak u novoj sesiji:**
1. Proveriti da su `tester` i `reviewer` dostupni kao tipovi agenata. Ako nisu, stati i
   javiti Petru. Ne zamenjivati ih sa `general-purpose`, jer hook-ovi iz agent fajlova
   onda ne važe.
2. Napraviti granu `sprint/pilot-tenant-isolation` iz `main`.
3. Docker mora da radi (Testcontainers). Petar je potvrdio da radi.
4. Ići gate po gate po CLAUDE.md „Gate loop": agent → hook → gate komanda → `reviewer`
   → commit `Gate <N>: …` → kratak status ovde.

**Polazno stanje testova:** 50 test slučajeva, od toga 47 test metoda. `RateLimitingTests`
ima jedan `[Theory]` sa 4 `[InlineData]`, koji se izvršava kao 4 slučaja. Zato je
47 + 3 = 50. Gate komande porede broj **izvršenih** slučajeva sa 50.

**Šta je utvrđeno u kodu (2026-11-12):**
- Tenant na staff endpointima dolazi **samo** iz JWT claim-a `tenant_id`
  (`HttpContextTenantContext`). Nema subdomena ni hedera. Javni endpointi
  (`GET /availability`, `POST /reservations`, javni bays i services) tenant određuju samo
  po `tenantSlug` i ne čitaju token.
- Staff endpointi za rezervacije: `GET /reservations?date=`, `PATCH /reservations/{id}/status`,
  `DELETE /reservations/{id}`, `GET /reservations/stats` (samo Owner), `POST /reservations/walk-in`.
  Endpoint `GET /reservations/{id}` ne postoji.
- Entitet `Customer` (`ITenantScoped`) nema nijedan staff endpoint. `CustomerAuthController`
  radi samo sa `/me` nad globalnim `CustomerAccount`.
- `IgnoreQueryFilters()` se koristi i van javnih endpointa: zajednički helper za
  kreiranje rezervacije (`ReservationsController.cs` ~374–452) poziva i javni
  `POST /reservations` i autorizovani walk-in. Upiti u helperu imaju eksplicitan
  `TenantId`, osim provere konflikta (~386), koja filtrira samo po `BayId`. Bay je
  prethodno proveren u tenantu, pa curenja nema. Upotrebljavaju ga i `AuthService`
  (login) i `TenantBootstrap`.

| Gate | Zadatak | Agent | Gate komanda | Stanje |
|---|---|---|---|---|
| 1 | `TenantIsolationReservationsTests.cs`. Korisnik tenanta A (Owner i Worker) nad podacima tenanta B: `PATCH /reservations/{B-id}/status` → 404 i zapis u bazi nepromenjen; `DELETE /reservations/{B-id}` → 404 i zapis i dalje postoji; `GET /reservations` i `GET /reservations/stats` ne sadrže rezervacije ni brojeve tenanta B; walk-in sa Bay ili Service ID-jem tenanta B → odbijen, u B ne nastaje ništa. **Dopuna (Petar):** javni `POST /reservations` sa slugom tenanta A i Bay ili Service ID-jem tenanta B → odbijen, u B ne nastaje ništa. **Dopuna (Petar), uslovna:** test „token iz A na zahtevu za B“ se piše samo ako se tenant određuje i iz subdomena, sluga ili hedera, a ne samo iz tokena. Na staff endpointima uslov **nije ispunjen** (samo JWT). Predlog orchestratora, koji Petar treba da potvrdi na početku sesije: jeftin regresioni test u kom token iz A i `?tenantSlug=<B>` na `GET /reservations` vraćaju samo podatke tenanta A. | `tester` | hook (build + svi testovi), pa `dotnet test --filter "FullyQualifiedName~TenantIsolation"`; ukupno 50 + N izvršenih, svi zeleni | ✅ |
| 2 | `TenantIsolationCustomersTests.cs`, posredna provera (Petar odobrio, jer staff endpoint za Customer ne postoji): (a) walk-in u A sa telefonom postojećeg Customer-a iz B pravi novog Customer-a u A, a B-ov ostaje netaknut; (b) `GET /reservations` u A ne otkriva ime ni telefon kupaca iz B; (c) `AppDbContext` sa tenant kontekstom A ne vidi Customer-e iz B (globalni filter). | `tester` | isto kao Gate 1 | ✅ |
| 3 | Revizija `IgnoreQueryFilters()`, **samo izveštaj, bez koda** (Petar odobrio). Za svaku upotrebu: fajl i linija, endpoint, da li je javni preko sluga i da li ima eksplicitan `TenantId` filter. Tabela ide ovde, a odstupanja se upisuju kao otvoreni nalazi. | `reviewer` | bez build-a; izlaz je tabela u ovom fajlu | ✅ |

**Odluke uz plan (Petar, 2026-11-12):**
- Posredna provera izolacije Customer-a (Gate 2) je u redu.
- Gate 3 je samo izveštaj. Odstupanja kod walk-in helpera (`IgnoreQueryFilters()` u
  autorizovanom toku, provera konflikta bez `TenantId`) rešavaju se u **posebnom
  zadatku**, po pravilu plan → potvrda → kod (logika rezervacija).
- Hard stop: ako bilo koji test pokaže stvarno curenje između tenanta, sprint staje i
  Petar odlučuje. Popravka nije deo ovog sprinta.

**Status po gate-ovima:**
- **Gate 1 ✅ (2026-11-12):** `TenantIsolationReservationsTests.cs` ima 18 slučajeva
  (12 metoda). Pokriveni su PATCH i DELETE nad tuđom rezervacijom (404, zapis
  nepromenjen), lista i stats bez podataka iz B, walk-in i javni POST sa tuđim bay-em ili
  servisom (404 i u B se ništa ne kreira), plus regresija za `?tenantSlug=<B>`. Testovi
  rade za Owner i Worker. Curenja nema. Hook je `PASS` (build 0 upozorenja i 0 grešaka,
  68/68 = 50 + 18), a `--filter TenantIsolation` daje 18/18. Reviewer je prvo vratio
  jedan nalaz: 404 kod odbijanja nije dokazivao razlog, jer kontroler isti 404 vraća za
  tenant, servis i bay. Rešeno je proverom poruke („Bay not found” / „Service not
  found”) i sa 3 pozitivne kontrole (201 sa A-ovim ID-jevima). Posle toga `ODOBRENO`.
- **Gate 2 ✅ (2026-11-12):** `TenantIsolationCustomersTests.cs` ima 5 slučajeva
  (3 metode):
  - (a) Walk-in u A sa telefonom kupca iz B pravi novog kupca u A, a B-ov kupac ostaje
    netaknut.
  - (b) Odgovor na `GET /reservations` u A nema ime ni telefon iz B, a ima A-ove
    podatke.
  - (c) `AppDbContext` sa tenant kontekstom A ne vidi kupce iz B, a kontekst za B ih vidi.

  Curenja nema. Hook je `PASS` (73/73 = 68 + 5), a `--filter TenantIsolation` daje 23/23.
  Reviewer je odmah vratio `ODOBRENO`. Potvrdio je da je (a) smislen test, jer se kupac
  traži tačnim poređenjem telefona bez normalizacije, pa bi bez uslova po tenantu bio
  pronađen B-ov kupac. Za (c) je potvrdio da testni `ITenantContext` pokreće isti
  globalni filter (`AppDbContext.cs:88`).
- **Gate 3 ✅ (2026-11-12):** revizija `IgnoreQueryFilters()`, samo izveštaj. U
  produkciji (`backend/src/`) ima 26 pojava u 8 fajlova, a u testovima 12. Orchestrator
  je broj proverio grep-om. Od toga je 15 OK, a 11 su odstupanja. Nijedno ne otvara put
  za curenje između tenanta. Odstupanja su upisana kao otvoreni nalazi T1–T7.
  Napomena: `Tenant` nije `ITenantScoped`, pa je `IgnoreQueryFilters()` na `db.Tenants`
  bez efekta. Globalni filter (`AppDbContext.cs:88`) važi za User, Customer,
  Reservation, Bay i Service. Putanje u tabeli su relativne u odnosu na
  `backend/src/WashBookPro.Api/`.

| # | Fajl:linija | Pozivalac / endpoint | Javni po slugu | Eksplicitan `TenantId` | Ocena |
|---|---|---|---|---|---|
| 1 | Modules/Tenants/TenantsController.cs:14 | GET /tenants (anoniman) | ne | ne, samo `IsActive` | ODSTUPANJE (T1) |
| 2 | Modules/Tenants/TenantsController.cs:27 | GET /tenants/by-slug/{slug} | da | da, po slugu | OK |
| 3 | Modules/Tenants/TenantBootstrap.cs:91 | CLI `bootstrap-tenant` | nije endpoint | ne, globalna jedinstvenost sluga | ODSTUPANJE (T6), namerno |
| 4 | Modules/Tenants/TenantBootstrap.cs:101 | CLI `bootstrap-tenant` | nije endpoint | ne, globalna provera emaila | ODSTUPANJE (T6), namerno |
| 5–9 | Common/Persistence/DevDataSeed.cs:23, 49, 72, 93, 112 | dev seed (samo Development) | nije endpoint | da | OK |
| 10 | Modules/Reservations/Data/ReservationSeed.cs:9 | dev seed (samo Development) | nije endpoint | da | OK |
| 11–12 | Modules/Reservations/BaysController.cs:44, 50 | GET /bays/public?tenantSlug= | da | da | OK |
| 13–14 | Modules/Reservations/ServicesController.cs:24, 30 | GET /services?tenantSlug= | da | da | OK |
| 15–17 | Modules/Reservations/ReservationsController.cs:52, 62, 99 | GET /availability | da | da | OK |
| 18 | Modules/Reservations/ReservationsController.cs:375 | `CreateReservationCoreAsync` (javni POST i walk-in sa JWT) | delimično | da | ODSTUPANJE (T3) |
| 19 | Modules/Reservations/ReservationsController.cs:380 | isto | delimično | da | ODSTUPANJE (T3) |
| 20 | Modules/Reservations/ReservationsController.cs:387 | isto, provera konflikta | delimično | **ne**, samo `BayId` | ODSTUPANJE (T3, T4) |
| 21 | Modules/Reservations/ReservationsController.cs:396 | isto, kupac po telefonu | delimično | da | ODSTUPANJE (T3) |
| 22 | Modules/Reservations/ReservationsController.cs:452 | isto, tenant za email | delimično | da | ODSTUPANJE (T3) |
| 23 | Modules/Reservations/ReservationsController.cs:597 | `ResolveTenantAsync` (javni) | da | da, po slugu | OK |
| 24 | Modules/Auth/Services/AuthService.cs:17 | POST /auth/login | ne | ne, email preko svih tenanata | ODSTUPANJE (T2) |
| 25 | Modules/Auth/Services/AuthService.cs:24 | POST /auth/login | ne | da, `user.TenantId` | OK |
| 26 | Modules/Auth/Services/AuthService.cs:39 | POST /auth/refresh | ne | ne, po refresh tokenu | ODSTUPANJE (T5) |

## Sprint `t2-staff-email` — plan po gate-ovima

Petar je odobrio plan 2026-11-12 (ADR-031, tačka 8). Grana je `sprint/t2-staff-email`.
Migracija `MakeStaffEmailGloballyUnique` je unapred odobrena, uključujući `UPDATE
lower(trim)`, zamenu indeksa i `CHECK`, i nije hard stop. Svaka druga izmena podataka
ili kolona jeste hard stop. Polazno stanje: 73 testa.

| Gate | Zadatak | Agent | Gate komanda | Stanje |
|---|---|---|---|---|
| 1 | `StaffEmail.Normalize` (`Trim` + `ToLowerInvariant`) u `AuthService.LoginAsync`, `TenantBootstrap.RunAsync` i `DevDataSeed`. Prazan email u servisu daje 401, a ne `NullReferenceException`. Provera da su owner i worker različiti radi nad normalizovanim vrednostima. | `backend-dev` | hook (build + svi testovi), 73/73 | ✅ |
| 2 | `AppDbContext`: unique indeks na `Email` umesto `(TenantId, Email)` i `HasCheckConstraint` `"Email" = lower(btrim("Email"))`. Migracija `MakeStaffEmailGloballyUnique`: prvo `UPDATE`, pa indeks i `CHECK`. `Down()` vraća sve na staro. | `backend-dev` | hook, pa `docker compose up --build -d` i `\d "Users"` u psql-u (unique indeks na `Email`, `CHECK` postoji, stari indeks ne postoji) | ✅ |
| 3 | `StaffEmailUniquenessTests.cs`: isti email u drugom tenantu daje `23505`; upis `OWNER@…` mimo aplikacije daje `23514`; bootstrap sa `OWNER@…` vraća `EmailAlreadyExists`; login sa `OWNER@…` i sa razmacima daje 200; ispravan email koji ne postoji daje 401; `null` email preko HTTP-a daje 400 (validacija `[ApiController]`); `""` i email od samih razmaka daju 401 (zaštita u servisu); nikad 500; bootstrap sa owner `a@x.rs` i worker `" A@x.rs "` vraća `InvalidConfiguration`. **Ispravka (2026-11-12, nalaz reviewer-a):** prvobitni kriterijum „`null` email daje 401” bio je pogrešan, jer validacija modela odbija `null` sa 400 pre poziva servisa. **Druga ispravka (Gate 3, empirijski):** `""` prolazi validaciju modela i dobija 401 iz servisa. Ranija tvrdnja da i `""` daje 400 nije bila proverena. | `tester` | hook, 73 + 15 = 88, svi zeleni | ✅ |
| 4 | Pravi HTTP na `localhost:8080`: `POST /auth/login` sa `owner@devwash.local`, sa `OWNER@devwash.local` i sa `" owner@devwash.local "`. | orchestrator | sva tri vraćaju 200 | ✅ |

**Status po gate-ovima:**

- **Gate 1 ✅ (2026-11-12):** dodat je nov `Modules/Auth/StaffEmail.cs` i
  normalizacija emaila u `AuthService.LoginAsync` (prazan email daje 401 pre upita),
  `TenantBootstrap` (normalizacija posle validacije, a i provera da su owner i worker
  različiti radi nad normalizovanim vrednostima) i `DevDataSeed`.
  - Prvi hook je bio `FAIL` (50/73). Uzrok je bio fixture `TestData.cs:124`, koji je
    upisivao email sa velikim slovom (`Owner-…`). `tester` je promenio samo tu liniju
    (email malim slovima), bez izmena asertacija.
  - Reviewer je dao 2 nalaza:
    - Poređenje owner/worker emaila bez `Trim` dovodilo je do neuhvaćenog
      `DbUpdateException`. Ispravljeno.
    - Kriterijum „`null` email daje 401” je bio pogrešan, jer `[ApiController]`
      vraća 400 pre poziva servisa. Kriterijumi za Gate 1 i Gate 3 su ispravljeni.

    Posle ispravki: `ODOBRENO`.
  - Konačan hook: `PASS` (build 0/0, 73/73).
- **Gate 2 ✅ (2026-11-12):** migracija `20261112023544_MakeStaffEmailGloballyUnique`.
  - `Up`: UPDATE na `lower(btrim)`, brisanje `IX_Users_TenantId_Email`, unique
    `IX_Users_Email` i `CK_Users_Email_Normalized`.
  - `Down`: vraća stari indeks i uklanja `CHECK`. UPDATE se namerno ne vraća.
  - EF nije generisao nijednu drugu promenu.
  - Hook: `PASS` (build 0/0, 73/73).
  - Dev baza (`docker compose up --build -d`): migracija je primenjena, `/health`
    vraća 200. `\d "Users"` pokazuje samo `PK_Users`, `IX_Users_Email` (UNIQUE) i
    `CK_Users_Email_Normalized`. Emailovi su `owner@devwash.local` i
    `worker@devwash.local`.
  - Reviewer: `ODOBRENO`, bez nalaza. Potvrdio je redosled operacija, a i da bi
    duplikat oborio celu migraciju u transakciji, glasno.
  - **Uočeno, van opsega:** `Users` nema strani ključ na `Tenants`. Upisano je u
    otvorene nalaze.
- **Gate 3 ✅ (2026-11-12):** nov `StaffEmailUniquenessTests.cs` sa 15 testova.
  Produkcioni kod nije menjan.
  - Pokriveno: `23505` na `IX_Users_Email` za isti email u drugom tenantu; `23514` na
    `CK_Users_Email_Normalized` za velika slova i za razmake, sa lowercase blizancem i
    bez njega; bootstrap (`EmailAlreadyExists` bez kreiranja ičega, `InvalidConfiguration`
    za owner = worker posle normalizacije, normalizovano čuvanje); login (velika slova i
    razmaci daju 200, nepostojeći email 401, `null` 400, `""` i sami razmaci 401).
  - Prvi hook je bio `FAIL` (86/87): test je očekivao 400 za `""`, a stvarno je 401.
    Kriterijum je ispravljen prema empirijskom rezultatu (vidi tabelu). Test tvrdi
    tačno 401 i dodat je slučaj sa samim razmacima.
  - Konačan hook: `PASS` (build 0/0, 88/88).
  - Reviewer: `ODOBRENO`, bez nalaza. Napomena: bootstrap testovi porede broj
    tenanata pre i posle, što je sigurno dok su sve test klase u `ApiCollection`
    (serijsko izvršavanje). Testovi pored toga proveravaju i odsustvo konkretnog
    sluga i emaila.
- **Gate 4 ✅ (2026-11-12):** pravi `POST /auth/login` na `localhost:8080` (Docker,
  build iz Gate 2) sa lozinkom `Owner123!`:
  - `owner@devwash.local`, `OWNER@devwash.local` i `" owner@devwash.local "` vraćaju 200.
  - Dodatno: `""` 401, `"   "` 401, `nobody@devwash.local` 401, `null` 400. Nijedan 500.

## Sprint A2 — plan po gate-ovima

Petar je odobrio plan 2026-12-22 (ADR-032). Grana je `sprint/A2`, iz
`sprint/t2-staff-email`. Polazno stanje: 88 testova. Svaki gate prolazi kroz hook i
`reviewer`. Filteri ispod se pokreću sa `dotnet test --filter` iz `backend/`, a
Playwright sa `pnpm exec playwright test` iz `web/`.

Unapred odobreno: migracije koje samo dodaju tabele i kolone; izmena dva očekivanja u
`CreateReservationTests.cs:35` i `:40` (`Pending` → `Confirmed`); paketi
`@playwright/test`, `qrcode`, `@types/qrcode`.

| Gate | Zadatak | Agent | Gate komanda | Stanje |
|---|---|---|---|---|
| 0 | Priprema: spajanje `origin/main`, dozvole, guard, novi agenti, `CLAUDE.md`, plan, ADR-032, ideje. | orchestrator | CI na PR-u zelen (88 testova); provera guard-a 26/26 | ✅ |
| 1 | Sesija na tabletu: osvežavanje tokena u svim pozivima terminala, istovremeni pozivi ne odjavljuju, prijava duža od 24 h. Uvodi se Playwright. | `frontend-dev` | `playwright test session` | ✅ |
| 2 | Bez dvostrukih rezervacija: zaključavanje reda boksa u transakciji, online odmah `Confirmed`, `NoShow` oslobađa termin. | `backend-dev`, `tester` | `~Concurrency`: 10 istovremenih zahteva daje jedan 201 i devet 409 | ✅ |
| 3 | `Worker` i PIN (API): upravljanje samo za vlasnika, `POST /terminal/session`. | `backend-dev`, `tester` | `~WorkerPin`: pogrešan PIN 403 (ne 401, jer web na 401 ponavlja zahtev i broji grešku dvaput), zaključavanje posle 5, tuđi radnik 404, PIN se ne vraća | ✅ |
| 4 | `Wash` i `AuditLog` (API): početak i kraj pranja, ista transakcija, bez duplikata. | `backend-dev`, `tester` | `~WashTests` i `~WashAuditTests`, pa pravi HTTP na `localhost:8080` | ✅ |
| 5 | Ispravke (API): izmena cene, storno, „nije došao“; `PATCH status` ne može da završi pranje; telefonska rezervacija bez obaveznog emaila. | `backend-dev`, `tester` | `~Audit`: svaka izmena ima staru i novu vrednost | ✅ |
| 6 | Izolacija i uloge za sve staff endpointe, stare i nove; kupčev token dobija 403. | `tester` | `~TenantIsolation` i `~Roles` | ✅ |
| 7 | Stranica „Radnici“ za vlasnika: dodavanje, PIN, isključivanje. | `frontend-dev` | `playwright test workers` | ✅ |
| 8 | Terminal, prikaz dana: teme, strelice, kalendar, „Danas“, najmanje 56 px. | `frontend-dev` | `playwright test terminal-day` na 1280×800 i 800×1280, pa `design-reviewer` | ✅ |
| 9 | Terminal, početak pranja: pločice, krugovi radnika, PIN, odjava posle 2 min. | `frontend-dev` | `playwright test wash-start`: dva radnika zaredom, svako pranje na pravo ime | ✅ |
| 10 | Terminal, kraj: naplata, ispravka cene, „nije došao“, rad bez interneta (storno nije na terminalu, vidi odluke). | `frontend-dev` | `playwright test wash-finish`, sa prekidom mreže i bez duplikata | ✅ |
| 11 | Završna provera: `security-reviewer` i `design-reviewer`, ispravke, PR. | orchestrator | svi testovi, Playwright i CI zeleni; nijedan kritičan ni važan nalaz | ✅ PR #2 spojen 2026-12-23, CI zelen |

**Petrove odluke tokom sprinta (2026-12-22):**

- PIN se traži za svako novo pranje, i kad isti radnik unosi dva zaredom.
- Pranje stornira samo vlasnik. Radnik može da otkaže rezervaciju dok pranje nije počelo.
- Cenu i način plaćanja radnik ispravlja samo za pranje završeno istog dana; starije samo vlasnik.
- Ekran na kome vlasnik stornira pranje ide u A3, uz pregled dana.
- 2026-12-23: nalazi B1 i B2 se rešavaju u A3, a B3 u A4 uz izmenu ADR-032.
- 2026-12-23: kad pranje kreće iz rezervacije, radnik uslugu samo vidi i ne bira je. Dodatnu
  uslugu iz cenovnika dodaje uz PIN, a cena se sabira (A3 Gate 1 i 2, izmena ADR-032).

**Status po gate-ovima:**

- **Gate 0 ✅ (2026-12-22):** `origin/main` je spojen u t2 bez konflikata i otvoren je PR #1
  (`78010d0`). CI je zelen, 88/88 testova. Guard propušta push samo na `sprint/<id>`, a
  odbija force, `main`, spajanje PR-ova i neodobrene pakete (26/26 slučajeva).
  - PR #1 je spojen u `main` (`f2d9b92`), CI na `main` zelen. Čeka Petra: potvrda da probna
    greška stiže u Sentry.
- **Gate 1 ✅ (2026-12-22):** terminal sam osvežava prijavu, istovremeni pozivi dele jedno
  osvežavanje, a prekid mreže više ne odjavljuje. Kolačić traje 7 dana i produžava se.
  Uveden je Playwright (`web/e2e/`, jedna prijava po ulozi po pokretanju).
  - Hook: `PASS` (`tsc`). Playwright `session`: 14/14 na Docker web-u.
  - Reviewer: jedan važan nalaz (spor odgovor je mogao da vrati tokene prethodnog
    korisnika) i dva sitna. Ispravljeno i pokriveno testom, zatim `ODOBRENO`.
  - Otvoreno: S1 u „Otvoreni nalazi“ (S2 je rešen u Gate 7).
- **Gate 2 ✅ (2026-12-22):** kreiranje rezervacije zaključava red boksa (`FOR UPDATE`), pa u
  istoj transakciji proverava preklapanje i upisuje. Mejl ide tek posle commit-a. Online
  rezervacija je odmah `Confirmed`, a `NoShow = 5` oslobađa termin.
  - Dokaz na starom kodu: 10 istovremenih zahteva za isti termin dalo je 10 rezervacija. Sada
    daje jednu i devet 409.
  - Hook: `PASS`, 94/94 (88 + 6). U `CreateReservationTests.cs` promenjena su samo dva
    unapred odobrena očekivanja.
  - Reviewer: jedan sitan nalaz (`FakeEmailService` nije bio bezbedan za paralelne pozive).
    Ispravljeno, zatim `ODOBRENO`.
  - Za Gate 5: `PATCH status` i dalje može da vrati otkazanu rezervaciju bez provere
    preklapanja.
- **Gate 3 ✅ (2026-12-22):** nov modul `Modules/Workers`: entitet `Worker`, upravljanje za
  vlasnika, `GET /terminal/workers` i `POST /terminal/session` (token od 15 min sa
  `worker_id`, uloga uvek `Worker`). Peti pogrešan PIN zaključava radnika na 5 min (429).
  Migracija `AddWorkers` samo dodaje tabelu. Dev radnici: Marko (1111) i Jovana (2222).
  - Hook: `PASS`, 118/118 (94 + 24).
  - Reviewer: dva sitna nalaza (promena PIN-a nije uvek otključavala radnika; jedan test je
    mogao slučajno da padne). Ispravljeno i pokriveno testom, zatim `ODOBRENO`.
  - Ograničenje: token radnika važi do 15 min i posle promene PIN-a. Isključenog radnika
    proverava Gate 4 pri svakom upisu.
- **Gate 8 ✅ (2026-12-22, urađen pre Gate 4 jer ne zavisi od njega):** terminal ima strelice,
  veliki kalendar i „Danas“ u gornjem desnom uglu, svetlu i tamnu temu (pamti se na uređaju)
  i kolone Zakazano / U toku / Završeno / Otkazano. Prošli dani su samo za pregled, a budući
  dozvoljavaju samo „Otkaži“, uz potvrdu.
  - Hook: `PASS` (`tsc`). Playwright `terminal-day` i `session`: 33/33 na Docker web-u; akcije
    nad rezervacijama su u testovima simulirane.
  - Reviewer: jedan važan nalaz (greška otkazivanja se gubila pri promeni dana) i tri sitna.
    Ispravljeno, zatim `ODOBRENO`. `design-reviewer`: jedna važna primedba (nedostajali snimci
    potvrde otkazivanja) i tri sitne, zatim `ODOBRENO`. Naziv „Walk-in“ menja Gate 9.
  - Za Gate 5: `DELETE /reservations/{id}` ne sme da otkaže pranje koje je u toku.
  - Za A3: dashboard vlasnika nema naziv ni boju za status 5 („Nije došao“).
- **Gate 4 ✅ (2026-12-22):** modul `Modules/Washes`: `POST /washes`, `POST /washes/{id}/complete` i
  `GET /washes?date=`. Radnik dolazi samo iz PIN tokena, isključen radnik dobija 403, a audit red
  se upisuje u istoj transakciji. Ponovljen zahtev sa istim ID-jem ne pravi duplikat. Migracija
  `AddWashesAndAuditLog` samo dodaje dve tabele i primenjena je na dev bazu.
  - Hook: `PASS`, 196/196 (118 + 78). Pravi HTTP: 16/16, audit redovi provereni u bazi.
  - Reviewer: jedan važan nalaz (ćirilična i latinična tablica bile su dva vozila; sada se prima
    samo latinica) i dva sitna. Ispravljeno, zatim `ODOBRENO`.
  - Otvoreno: S4 i S5. `priceReason` je slobodan tekst i ulazi u audit log.
- **Gate 7 ✅ (2026-12-22):** stranica „Radnici“ za vlasnika: dodavanje, preimenovanje, novi PIN,
  isključivanje i ponovno uključivanje, i na telefonu. Meni dashboarda je ispod `md` gornja traka.
  Rešen je i S2: pogrešna lozinka sada prikazuje poruku.
  - Hook: `PASS` (`tsc`). Playwright `workers`, `session` i `terminal-day`: 51/51. Stranica je
    posebno proverena u pregledaču sa pravim API-jem.
  - Reviewer: jedan važan nalaz (zakasneli odgovor je zatvarao otvoren dijalog) i tri sitna;
    `design-reviewer`: četiri sitna. Ispravljeno, zatim oba `ODOBRENO`.
- **Gate 9 ✅ (2026-12-22):** početak pranja na terminalu: tablica, usluga, boks, krug radnika i PIN
  za svako pranje. Token i PIN su samo u memoriji, a posle 2 min mirovanja radnik se odjavljuje.
  Prikaz dana sada pokazuje pranja. „Walk-in“ je zamenjen sa „Novo pranje“ i „Zakaži“
  (telefonska rezervacija, email nije obavezan).
  - Hook: `PASS` (`tsc`). Playwright `wash-start`, `terminal-day`, `session` i `workers`: 80/80. Test sa
    dva radnika ide na pravi API. Tablica rezervacije i rezervacija bez emaila su simulirane dok
    se Gate 5 ne pokrene u kontejneru.
  - Dodiri: 7 za pranje bez rezervacije (plus kucanje tablice), 6 iz rezervacije. Vreme na pravom
    tabletu nije mereno.
  - Reviewer: jedan važan nalaz (ponovljeno slanje drugog radnika izgledalo je kao njegov uspeh) i
    tri sitna; `design-reviewer`: jedna važna primedba (dugmad nove rezervacije van ekrana) i dve
    sitne. Ispravljeno, zatim oba `ODOBRENO`.
  - Za Gate 10: nezavršen unos mora da preživi osvežavanje stranice, sa istim ID-jem pranja.
- **Gate 5 ✅ (2026-12-22):** `POST /washes/{id}/void` (samo vlasnik), `PATCH /washes/{id}` (ispravka
  cene i plaćanja, razlog obavezan) i `POST /reservations/{id}/no-show`. `PATCH status` više ne može
  da započne, završi ni oživi rezervaciju, a otkazivanje ne prolazi kad je pranje u toku.
  Telefonska rezervacija radi bez emaila, a `GET /reservations` vraća i tablicu. Bez migracije.
  - Hook: `PASS`, 264/264 (196 + 68). `~Audit`: 73/73. Pravi HTTP: 23/23, audit redovi provereni.
  - Petar je odobrio izmenu jednog postojećeg testa
    (`Reservation_reset_to_confirmed_still_cannot_get_a_second_wash`): stanje se postavlja u bazi,
    jer je stari zahtev sada zabranjen.
  - Reviewer: jedan važan nalaz (ispravka načina plaćanja brisala je razlog popusta). Ispravljeno i
    pokriveno testom, zatim `ODOBRENO`.
- **Gate 6 ✅ (2026-12-22):** testovi izolacije i uloga za sve endpointe. Spisak endpointa se uzima iz
  pokrenute aplikacije i test pada ako nov endpoint nema određene uloge. Kupčev token dobija 403 na
  svim staff endpointima. Curenje između tenanta nije nađeno.
  - Hook: `PASS`, 455/455 (264 + 191). Testovi padaju na simulirano curenje (22 slučaja).
  - Nađena i ispravljena jedna greška: `POST /workers` sa tokenom nepostojećeg tenanta vraćao je
    500, a sada `POST` i `PATCH /workers` vraćaju 401.
  - Reviewer: jedan važan nalaz (dva testa ne bi primetila curenje) i jedan sitan. Ispravljeno,
    zatim `ODOBRENO`.
  - Otvoreno: S6.
- **Gate 10 ✅ (2026-12-22):** naplata („Gotovo i naplaćeno“), ispravka današnjeg pranja i „Nije
  došao“ na terminalu; storna nema. Uneti podaci preživljavaju prekid mreže i osvežavanje stranice
  (traka „Nije poslato“), šalju se ponovo samo uz PIN i sa istim ID-jem. Ako server već ima
  drugačiji zapis ili je pranje stornirano, unos ostaje kao upozorenje dok ga radnik ne zatvori.
  - Hook: `PASS` (`tsc`). Playwright, svih pet grupa: 113/113 u jednom pokretanju, uključujući test na
    pravom API-ju. Naplata po cenovniku: 7 dodira.
  - Izmenjeni postojeći testovi: nova dugmad u proverama, a test za ponoć preskače do 23:58 pa kroz
    ponoć ide otkucaj po otkucaj (17 s → 1 s, provere iste).
  - Reviewer: četiri važna nalaza u prvom krugu (gubitak ili pogrešan prikaz neposlatih podataka,
    stara ispravka preko novije) i jedan u drugom (storno); `design-reviewer`: dve važne primedbe.
    Ispravljeno i pokriveno testovima, zatim oba `ODOBRENO`.
  - Ograničenja: stranica ne može da se otvori dok web server nije dostupan (nema service worker-a).
    Podaci se čuvaju od unosa PIN-a, ne tokom kucanja. Dve ispravke istog pranja u razmaku do 30 s:
    važi poslednja, a obe su u audit logu.
- **Gate 11 ✅ (2026-12-23):** bezbednosni pregled celog sprinta: nema kritičnih nalaza ni
  curenja između tenanta. Ispravljeno:
  - zaključavanje radnika zbog pogrešnog PIN-a upisuje `worker.locked` u audit log;
  - svako pranje vraća `lastCorrection`, a kartica prikazuje „Ispravka: ime, vreme“;
  - `POST /auth/logout` gasi refresh token i na serveru; osvežavanje tokena se prekida posle 15 s;
  - ograničene dužine teksta i telo do 16 KB na oba endpointa za rezervaciju;
  - `POST /terminal/session`: 30 zahteva u minuti po nalogu;
  - email adrese van naših logova u API-ju, klikovi (nazivi dugmadi sa tablicom) van Sentry-ja;
  - tekstovi na terminalu bez muškog roda („Naplata: Jovana“).
  - Hook: `PASS`, 487/487. Playwright, svi testovi sa novim backendom: 126/126. Pravi HTTP zahtevi: sve
    prošlo (ispravka radnika i vlasnika, zaključavanje, limiti, odjava).
  - Izmenjen postojeći test: `Walk_in_is_started_and_completed` u tačnom spisku polja očekuje i
    `lastCorrection` (provera je stroža).
  - `reviewer` i `design-reviewer`: `ODOBRENO`. `security-reviewer`: poslate ispravke zatvorene,
    otvoreni su B1–B5 i S1 u „Otvoreni nalazi“.

---

## Sprint A3 — plan po gate-ovima

Sprintovi A2–A4 su odobreni jedan za drugim (2026-12-22). Grana je `sprint/A3`, iz `sprint/A2`.
Polazno stanje: 487 backend testova, 126 Playwright testova. Svaki gate prolazi kroz hook i
`reviewer`, a gate-ovi sa ekranima i kroz `design-reviewer`.

**Petrove odluke (2026-12-23):** logo perionice se čuva u PostgreSQL bazi, do 200 KB po perionici.
MinIO se uvodi kad bude više slika. Dashboard dobija izbor teme kao terminal (Gate 5b, van
prvobitnog plana, na Petrov zahtev).

| Gate | Zadatak | Agent | Gate komanda | Stanje |
|---|---|---|---|---|
| 1 | Usluga iz rezervacije se ne menja; dodavanje usluga na pranje, API. | backend-dev | `dotnet test --filter "FullyQualifiedName~WashExtra"` i pravi HTTP zahtevi | ✅ |
| 2 | Isto na terminalu: usluga samo za čitanje, „+ Dodaj uslugu“, upozorenje na sledeću rezervaciju. | frontend-dev | `playwright test wash-extra wash-start wash-finish` | ✅ |
| 3 | Radno vreme po danima i neradni dan; pranje u toku zauzima boks za online termine; B5, S4. | backend-dev | `dotnet test --filter "FullyQualifiedName~Availability\|FullyQualifiedName~OpeningHours"` | ✅ |
| 4 | Dnevni presek iz `Wash`, stanje kase i POS zbir, pregled audit loga, API. | backend-dev | `dotnet test --filter "FullyQualifiedName~DailyReport\|FullyQualifiedName~CashCount"` | ✅ |
| 5 | Dashboard: pregled dana, kasa i razlike, audit log, storno (vlasnik), nalaz B. | frontend-dev | `playwright test owner-day` | ✅ |
| 5a | Zakazivanje na terminalu nudi samo slobodne termine (Petar, 2026-12-23: nudilo je i zauzete); dugme „Zakaži termin“; poruke na srpskom. | frontend-dev | `playwright test phone-booking terminal-day` | ✅ |
| 5b | Svetla i tamna tema u dashboardu (sunce i mesec, kao na terminalu); boje svih ekrana dashboarda prelaze na `--wb-*` tokene. | frontend-dev | `playwright test dashboard-theme owner-day workers` | ✅ |
| 6 | Podešavanja perionice, API: naziv, logo, boja, adresa, telefon, mapa. | backend-dev | `dotnet test --filter "FullyQualifiedName~TenantSettings"` | ✅ osim javne boje i logoa |
| 7 | Podešavanja i QR kod u dashboardu; javna stranica i terminal sa podacima perionice; „undefined“ i „Car/Van“. | frontend-dev | `playwright test settings booking` | ✅ |
| 8 | Završna provera: `security-reviewer` i `design-reviewer`, ispravke, PR. | orchestrator | svi testovi, Playwright i CI zeleni; nijedan kritičan ni važan nalaz | delimično, čeka Petra |

**Status po gate-ovima (A3):**

- **Gate 1 ✅ (2026-12-23):** pranje iz rezervacije uvek ima rezervisanu uslugu (inače 409).
  `POST /washes/{id}/extras` i `extras` uz naplatu dodaju usluge iz cenovnika uz PIN; cena je zbir.
  Ista usluga ide na pranje samo jednom, jer se dodata ne briše. Migracija `AddWashExtras` samo
  dodaje tabelu.
  - Hook: `PASS`, 512/512 (487 + 25). Pravi HTTP zahtevi: 15/15, audit redovi ispravni.
  - Izmenjeni postojeći testovi, nijedna provera nije oslabljena: `extras` u tačnom spisku polja;
    priprema koristi rezervisanu uslugu; testovi izolacije i uloga pokrivaju novu tabelu i endpoint.
  - Reviewer: `ODOBRENO`. Pravilo „samo jednom“ dodato je posle primedbe `design-reviewer`-a.
- **Gate 2 ✅ (2026-12-23):** na terminalu se usluga iz rezervacije samo vidi. „+ Dodaj uslugu“ postoji na
  kartici u toku (7 dodira) i u naplati (jedan PIN za sve). Upozorenje kad pranje prelazi u sledeću
  rezervaciju na boksu. Kad radnik pošalje naplatu, iznos se menja samo njegovim dodirom.
  - Hook: `PASS` (`tsc`). Playwright, svi testovi sa novim backendom: 156/156.
  - Izmenjen postojeći test: `wash-start.spec.ts` (usluga samo za čitanje, novo dugme na kartici).
  - Reviewer: dva važna nalaza (iznos sačuvane naplate se menjao sam) i pet sitnih, ispravljeno u tri
    kruga, zatim `ODOBRENO`. `design-reviewer`: jedna sitna primedba, ispravljena.
  - Napomena: polje za razlog se otvara na tačan tekst „Unesite razlog niže cene.“ iz API-ja.
- **Gate 3 ✅ (2026-12-23):** radno vreme po danima (`GET/PUT /tenant/opening-hours`, samo vlasnik); bez
  unetog važi staro radno vreme. Neradan dan nema termina, a pranje u toku zauzima boks. Online
  rezervacija van radnog vremena ili preko pranja u toku dobija 409; zakazivanje telefonom nema ta
  ograničenja. Rešeni B5 (radnik ne menja rezervacije iz prošlih dana, pranje kreće samo iz
  današnje) i S4 (cena 0 do 1.000.000, trajanje 5 do 720 minuta).
  - Hook: `PASS`, 592/592 (512 + 80). Pravi HTTP zahtevi: 12/12. Migracija samo dodaje tabelu.
  - Izmenjena je samo priprema postojećih testova (rezervacija za danas), nijedna provera.
  - Reviewer: jedan sitan nalaz (testovi oko ponoći), ispravljen, zatim `ODOBRENO`.
  - Ograničenja: kraj radnog vremena najkasnije 23:55. Početak pranja koji čeka slanje preko ponoći
    dobija 409, pa se unosi kao pranje bez rezervacije.
- **Gate 5 ✅ (2026-12-23):** „Pregled dana“ je početna strana vlasnika: zbir, ishod kase i kartica, unos
  kase, „Obratite pažnju“, po radnicima i uslugama, pranja sa ispravkom i stornom. „Istorija promena“
  prikazuje audit log rečenicama. Rešeni nalazi B i C, status „Nije došao“ ima naziv i boju.
  - Hook: `PASS` (`tsc`). Playwright `owner-day` 26/26 i `workers`, sve sa lažnim API-jem. Dok Gate 4 nije
    gotov, stranica sa pravim API-jem prikazuje grešku.
  - Izmenjen postojeći test: početna strana vlasnika u `e2e/roles.ts`.
  - Reviewer: tri važna nalaza (zastareli zbirovi, zaglavljeno učitavanje, gubitak unosa pri kasnom
    odgovoru); `design-reviewer`: četiri važne primedbe. Ispravljeno, zatim oba `ODOBRENO`.
  - Prihvaćeno: prelazak na drugi dan strelicama odbacuje nesačuvan unos kase bez pitanja.
- **Gate 8, delimično (2026-12-23):** `security-reviewer` je u tri kruga pregledao ceo sprint. Curenja
  između perionica nema, a zbirovi su ispravni. Ispravljeno: „Rezervacija bez pranja“ u pregledu dana,
  linkovi u imenu i tablici online rezervacije (400 sa porukom), logo bez čitanja slike kod 304.
  - Hook: `PASS`, 756/756 (721 + 35). Playwright: 253/253. Pravi HTTP zahtevi: 5/5. Reviewer:
    `ODOBRENO` posle dva važna nalaza (tablica i goli domen) i jednog sitnog.
  - **Čeka Petra**, jer se menja postojeći test. Izmene su pripremljene, van git-a
    (`backend/tests/WashBookPro.Api.Tests/bin/pending-8a…` i `…8b…`):
    1. **[važno]** „Otkazano na dan termina“ u pregledu dana. Bez toga radnik može da otkaže termin
       pred početak i opere bez unosa, a trag ostaje samo u istoriji promena. Test
       `Plate_and_reservation_kinds_are_flagged_with_the_customer` dobija jednu stavku više.
    2. [sitno] Online rezervacija u prošlosti i manje od 20 minuta unapred se odbija. Do tada stranac
       može da napravi lažna upozorenja „Rezervacija bez pranja“. Menja se priprema četiri testa, a
       `A_late_wash_blocks_only_up_to_now` postaje slabiji.
    3. Javna boja i logo (vidi Gate 6), test `OpeningHoursTests`.
  - Za A4, pre pilota: **B6 [važno]**, zatrpavanje javnim rezervacijama (vidi „Otvoreni nalazi“).
- **Gate 6, delimično (2026-12-23):** podešavanja perionice (`GET/PUT /tenant/settings`), logo u bazi do
  200 KB (`PUT/DELETE /tenant/logo`, javni `GET /tenants/by-slug/{slug}/logo`), samo za vlasnika;
  izmene ulaze u istoriju promena, bez broja telefona.
  - Hook: `PASS`, 721/721 (648 + 73). Pravi HTTP zahtevi: 19/19. Migracija dodaje kolonu `BrandColor`
    i tabelu `TenantLogos`. Reviewer: `ODOBRENO`.
  - **Čeka Petra:** boja i logo još nisu u javnim podacima (`by-slug`), pa ih kupci i terminal ne vide.
    `OpeningHoursTests` tačno nabraja javna polja, a izmena očekivanja u postojećem testu traži
    odobrenje (hook je zbog toga jednom dao `FAIL-3X`). Izmena je spremna, van repozitorijuma.
- **Gate 7 ✅ (2026-12-23):** stranica „Podešavanja“ (podaci, logo, boja, radno vreme), QR kod za štampu
  i link; javna stranica sa zaglavljem perionice, radnim vremenom, mapom i obaveštenjem o podacima;
  naziv i logo na terminalu. Rešeni „undefined“ (kategorija nije pratila uslugu) i „Car/Van“.
  Podaci o rezervaciji više nisu u adresi stranice potvrde.
  - Hook: `PASS` (`tsc`). Playwright `settings booking dashboard-theme session`: 64/64, uz jednu pravu
    rezervaciju. Podešavanja i logo su provereni sa lažnim odgovorima, a sa pravim API-jem posle Gate 6.
  - Reviewer: u tri kruga dva važna i pet sitnih nalaza; `design-reviewer`: tri sitne primedbe.
    Ispravljeno, zatim oba `ODOBRENO`.
  - Prihvaćeno: dugme ili gest „nazad“ u browseru odbacuje nesačuvana podešavanja bez pitanja, jer
    Next 16 nema način da se to uhvati. Linkovi, osvežavanje, zatvaranje i odjava pitaju.
  - Tekst obaveštenja o podacima (`privatnost/privacyText.ts`) čeka pravnu proveru.
- **Gate 4 ✅ (2026-12-23):** dnevni presek (`GET /reports/daily`), kasa (`PUT /reports/daily/{date}/cash`)
  i istorija promena (`GET /audit`), samo za vlasnika. Izveštaj se čita iz jednog trenutka baze.
  Statistika prihod i broj završenih uzima iz `Wash`. Slanje mejla ima rok od 8 sekundi.
  - Hook: `PASS`, 648/648 (592 + 56). Migracija samo dodaje tabelu `CashCounts`.
  - Pravi HTTP zahtevi: zbirovi pre i posle naplate, ispravke i storna se slažu, radnik dobija 403.
    `owner-day` 28/28, uz test koji ekran poredi sa pravim API-jem.
  - Izmenjena je samo priprema postojećih testova izolacije (prava pranja umesto rezervacija), uz
    dodatnu proveru `revenueRsd == 0`.
  - Reviewer: jedan važan nalaz (test izolacije više ne bi uhvatio curenje) i jedan sitan;
    ispravljeno, zatim `ODOBRENO`.
- **Gate 5b ✅ (2026-12-23):** svetla i tamna tema u dashboardu (sunce i mesec u zaglavlju), odvojeno
  od terminala; podrazumevana je svetla. Svi ekrani dashboarda koriste `--wb-*` tokene, a rezervacije i
  usluge su na telefonu složene u redove. Uz to: srpski nazivi u formi za uslugu i jasna greška sa
  „Pokušaj ponovo“ na Boksovima, Statistikama i Uslugama.
  - Hook: `PASS` (`tsc`). Playwright: `dashboard-theme` 16/16, `owner-day` 28/28, `workers` 18/18.
  - Reviewer: jedan važan nalaz („Kombi“ bi se u novoj perionici snimio umesto `Van`) i jedan sitan;
    `design-reviewer`: dve važne i četiri sitne primedbe. Ispravljeno, zatim oba `ODOBRENO`.
- **Gate 5a ✅ (2026-12-23):** „Zakaži termin“ na terminalu nudi samo slobodne termine sa servera, a boks
  dolazi uz termin. „Drugo vreme“ (sat i minut, 24 h) je za dogovor van spiska. Posle prekida veze
  forma prvo proveri da li je rezervacija već upisana, pa ne nastaje dupla.
  - Hook: `PASS` (`tsc`). Playwright `phone-booking terminal-day wash-start`: 69/69, uz jedan test na
    pravom API-ju (svako pokretanje ostavlja jednu otkazanu rezervaciju u dev bazi).
  - Izmenjeni postojeći testovi: nazivi i koraci nove forme u `wash-start` i `terminal-day`.
  - Reviewer: jedan važan nalaz (dupla rezervacija posle prekida) i pet sitnih; `design-reviewer`: dve
    važne primedbe. Ispravljeno, zatim oba `ODOBRENO`.

## Sprint A4 — plan po gate-ovima

Grana je `sprint/A4`, iz `sprint/A3` (spojeno), a dopune su na `sprint/A4-dopune`. Podelu na gate-ove je
Petar potvrdio 2026-12-23.

| Gate | Zadatak | Agent | Gate komanda | Stanje |
|---|---|---|---|---|
| 1 | S1: izgubljen odgovor na osvežavanje tokena ne odjavljuje tablet. | backend-dev | `dotnet test --filter "FullyQualifiedName~RefreshGrace"` | gotovo, PR #4; dopuna ADR-005 odobrena i spojena |
| 2 | B3: zaključavanje PIN-a raste (5 min, 15 min, 1 h), ADR-032. | backend-dev, frontend-dev | `dotnet test --filter "FullyQualifiedName~WorkerPin"`, `playwright test workers wash-start` | gotovo, `d725ac4` |
| 3 | B6: dnevni limit javnih rezervacija, IPv6 po /64. | backend-dev | `dotnet test --filter "FullyQualifiedName~RateLimiting"` | gotovo, `8d28146` |
| 4 | Backup baze i probano vraćanje, kopija van servera, uputstvo za puštanje (`infra/PUSTANJE-I-BACKUP.md`). | orchestrator (Petar dozvolio samo nove fajlove u `infra/`) | vraćanje kopije u zasebnu bazu i poređenje broja redova | gotovo: 200000/200000 redova; oštećena kopija i pogrešna potvrda ne menjaju pravu bazu |
| 5 | Uputstvo za radnike na jednoj strani (`docs/uputstvo-za-radnike.pdf`). | orchestrator | pregled na papiru | gotovo, tekst odobrio Petar |
| 6 | Završna provera i PR. | orchestrator | svi testovi, Playwright i CI zeleni | backend 779/779, Playwright 260/260; PR #5 spojen |
| 7 | Odobrene dopune posle pregleda: C1 (15 pogrešnih PIN-ova ukupno), boja i logo na javnoj strani, otkazano istog dana u pregledu, najmanje 20 min unapred. | backend-dev, frontend-dev | `--filter-class "*WorkerPin*"`, pravi HTTP | gotovo, `2fe61b6` |
| 8 | Online rezervacija najviše 60 dana unapred. | backend-dev, frontend-dev | `--filter-class "*ReservationHorizon*"`, `playwright test booking`, pravi HTTP | gotovo: dan 60 prolazi, dan 61 dobija 400; stari testovi koji zakazuju 2030. rade sa lažnim satom (odobrio Petar) |
| 9 | Lista čekanja uklonjena, `/` vodi na prijavu. | frontend-dev | `playwright test session` | gotovo |
| 10 | Zakazivanje sa telefona, za QR kod (Petar odobrio 2026-12-23): polja bez uvećavanja i sa automatskim popunjavanjem, strana sama dolazi do sledećeg koraka, veći kalendar i dugmad, manje zaglavlje posle prvog koraka, naziv perionice na potvrdi. (Svako vreme jednom i sa više boksova server je već radio; sada je pokriveno i testom.) | frontend-dev | `playwright test booking` na 360×640 i 390×844, sa jednim i tri boksa; `design-reviewer`; na kraju pravi telefon | gotovo, PR #7, `booking` 52/52, oba pregleda `ODOBRENO`; pravi telefon (iPhone) se proverava kad aplikacija bude na serveru |
| 11 | Posle završnog bezbednosnog pregleda (Petar odobrio 2026-12-23): pregled dana prikazuje svako otkazivanje koje nije uradio vlasnik, i od ranijih dana; prva Google prijava gasi staru lozinku kupca; isključena perionica ne prima rezervacije; kopije baze u `.gitignore`. | backend-dev | `--filter-class "*DailyReport*"`, ceo skup, pravi HTTP | gotovo, PR #8 spojen: backend 841/841, Playwright `owner-day` i `booking` 86/86, pravi HTTP 15/15; reviewer `ODOBRENO`, bezbednosni pregled bez kritičnih i važnih nalaza |
| 12 | Raspored pregleda dana (Petar odobrio 2026-12-23): „Obratite pažnju“ je visoka kao „Kasa“ i skroluje se samo unutar okvira, pa ispod „Kase“ nema praznine. Na telefonu je lista iza dugmeta sa brojem stavki. | frontend-dev | `playwright test owner-day dashboard-theme`; `design-reviewer` | gotovo na grani `sprint/A4-pregled-dana`: `owner-day` 36/36, `dashboard-theme` 16/16; reviewer našao da točkić ne pomera stranu iznad kratke liste, ispravljeno i pokriveno testom; u tri stara testa dodat dodir na dugme na 390 px (odobrio Petar), sve provere iste |

Van gate-ova, radi Petar: server, DNS, Resend domen, uptime monitor, provera na tabletu.

## Predlozi zadataka za naredne sprintove

- **Lint u web-u.** Popraviti postojeće lint greške (`<a href="/">` u
  `app/(auth)/login/page.tsx`, `setState` u `useEffect` u `ReservationsView.tsx` i ostale
  koje `pnpm lint` prijavi), pa dodati `pnpm lint` u gate hook i u CI. Do tada lint nije
  deo gate-a jer bi uvek padao.

---

## Šta nedostaje za A2 i A3 (iz pregleda koda)

Odluke su donete 2026-12-22 (ADR-032). Spisak ostaje kao opis polaznog stanja:

- **Model „pranja".** Danas postoji samo `Reservation`. Plan traži unos pranja
  sa tablicom, uslugom, cenom, načinom plaćanja i radnikom. Odluka: proširiti
  `Reservation` ili uvesti poseban entitet.
- **Walk-in traži ime, telefon i email kao obavezne** (`WalkInRequest.cs`).
  Sa tim se ne postiže unos za manje od 20 sekundi.
- **Nema snimljene cene.** `GetStats` računa prihod iz trenutne cene usluge,
  pa promena cenovnika menja istoriju. Bez snimljene cene poređenje sa kasom
  nema smisla.
- Ne postoje: PIN prijava radnika, radnik na pranju/rezervaciji, status
  „nije došao", razlog storniranja, razlog za cenu ispod cenovnika, `AuditLog`,
  unos stanja kase. `DELETE /reservations/{id}` već ne briše, nego postavlja
  status `Cancelled`.

---

## Otvoreni nalazi

### UI prazna stanja i obrada grešaka (iz P1)

Prioritet: **B** i **C**.

- **A** `web/app/(dashboard)/dashboard/services/page.tsx:129-156` — sa 0 usluga samo naslov i dugme, bez poruke. Potvrđeno uživo.
- **B** `web/app/(dashboard)/dashboard/reservations/ReservationsView.tsx:17-19` — greška API-ja prikaže "Nema rezervacija za izabrani dan." (lažno prazno stanje) i unhandled `ApiError`. Potvrđeno uživo.
- **C** `web/app/(dashboard)/dashboard/reservations/ReservationCalendar.tsx:17-27` — boksovi se izvode iz rezervacija, pa boks bez rezervacija za dan nije vidljiv. Potvrđeno uživo.
- **D** `web/app/terminal/[slug]/WalkInDialog.tsx:125-139` — prazan `<select>` za usluge ili boksove bez poruke (samo kod).
- **E** `web/app/(dashboard)/dashboard/bays/BaysView.tsx:99-162` — 0 boksova: samo red za dodavanje, bez poruke (samo kod).
- **F** `web/app/(dashboard)/dashboard/services/page.tsx:136` — `categoryLabel[category]` nema fallback (samo kod).
- **G** `web/app/(dashboard)/dashboard/services/page.tsx:68-77` — `load()` bez `catch`, prazna stranica pri grešci (samo kod).
- **H** `web/app/(dashboard)/dashboard/stats/StatsView.tsx:106` — `: null` pri grešci, ostaje samo banner (samo kod, manji rizik).
- **I** `web/app/terminal/[slug]/TerminalView.tsx:36-38` — bez tokena `loading` ostaje true, "Učitavanje..." zauvek (samo kod).
- **J** `web/app/profil/page.tsx:476` — `loading || !profile` bez poruke; prazno telo odgovora daje skeleton zauvek (teorijski).

Referentni obrazac: booking flow (`web/app/book/[slug]/CategoryStep.tsx:61-63`, `DateTimeStep.tsx:101-103`).

### Ostalo

- **S1, rešeno u A4 Gate 1, PR #4** (2026-12-23): prethodni token važi još 5 minuta
  i jednom, a tada se gasi tekući, pa sesija ostaje jedna. Odjava radi i sa prethodnim tokenom.
  Hook `PASS` 772/772, Playwright `session` 23/23, pravi HTTP zahtevi 9/9, reviewer `ODOBRENO`.
  ADR-005 je dopunjen (Petar odobrio 2026-12-23). Bez Web Locks
  (samo običan http) dva taba i dalje mogu da se odjave; produkcija je na https.
- **S1, prvobitni nalaz (rešen, vidi iznad), izgubljen odgovor na refresh** (A2 Gate 1, 2026-12-22): ako server zameni refresh
  token, a odgovor se izgubi zbog prekida mreže, tablet ostaje sa poništenim tokenom i sledeći
  pokušaj ga odjavi (`AuthService.cs:49-52`). Predlog: kratak period u kome važi i prethodni
  token.
  Predlog posle pregleda (Gate 11): prethodni token važi još 5 minuta i samo jednom, zamena je
  atomska, a odjava i prijava ga brišu i kad stigne prethodni token. Uraditi u A4, pre pilota: prekid
  osvežavanja posle 15 s može da izazove isti problem. Traži dve nove kolone.
- **B1 [važno], keš upisan kao „Kartica“** (A2 Gate 11): poređenje sa kasom to ne vidi. Predlog za A3:
  vlasnik uz stanje kase unosi i dnevni zbir sa POS terminala. Odobreno 2026-12-23.
- **B2 [važno], jeftinija usluga od rezervisane** (A2 Gate 11): razlog se ne traži, jer se cena
  poredi sa izabranom uslugom. Predlog za A3: pregled dana ističe pranja čija se usluga ili tablica
  razlikuje od rezervacije. Odobreno 2026-12-23.
- **B3, rešeno u A4 Gate 2** (2026-12-23): zaključavanje traje 5 min, 15 min, pa 1 h. Brojač gasi nov PIN
  od vlasnika, ili tačan PIN tek 24 h posle kraja poslednjeg zaključavanja. Migracija dodaje jednu kolonu.
  Terminal pokazuje preostalo vreme i dugme „Imam novi PIN“. Hook `PASS` 763/763, Playwright 150/150,
  pravi HTTP zahtevi: 300, 900, 3600, 3600 s. Reviewer: prepoznavanje po tekstu zamenjeno poljem `locked`,
  pa `ODOBRENO`; design-reviewer: tastatura je skakala, pa `ODOBRENO`.
  Redni broj zaključavanja je u istoriji promena od A4 Gate 7.
  Ostaje: između dve ispravne prijave radnika kolega i dalje ima do 4 pokušaja bez zaključavanja.
- **B3, prvobitni nalaz (rešen, vidi iznad), pogađanje PIN-a danima** (A2 Gate 11): zaključavanje je uvek 5 minuta. Predlog za A4:
  5 min, 15 min, 1 h; traži novu kolonu i izmenu ADR-032. Odobreno 2026-12-23.
- **B6, rešeno u A4 Gate 3** (2026-12-23): uz 6 zahteva na 15 min važi i 20 dnevno po adresi, IPv6 se
  broji po /64. Odbijen zahtev ne troši nijedan limit. Kupac vidi poruku servera i broj telefona perionice.
  Hook `PASS` 779/779, Playwright `booking` 41/41, pravi HTTP: sedmi zahtev u 15 min i 21. u danu dobijaju
  429. Reviewer i design-reviewer `ODOBRENO`. Najdalji datum je 60 dana (A4 Gate 8).
- **Bezbednosni pregled A4** (2026-12-23): nema curenja između perionica. Otvoreno:
  - **C1, rešeno u A4 Gate 7** (2026-12-23): zbirni brojač koji tačan PIN ne briše zaključava na 15 grešaka,
    a gasi ga nov PIN ili 24 h bez greške (dopuna ADR-032).
  - **C2 [važno], pre produkcije:** iza Dockera svi IPv6 posetioci mogu da dele jedan limit. Za pilot ne
    praviti AAAA zapis za `api.` domen. Pre uključivanja IPv6 dodati zbirni limit po /48.
  - **C3 [sitno]:** dnevni limit troše i odbijene rezervacije (400, 409), za sve perionice zajedno.
  - **C4 [sitno], za uputstvo:** kolega može namerno da zaključa radnika do 1 h. Radnik tada zove vlasnika za
    nov PIN, a pranje do tada upisuje drugi radnik pod svojim PIN-om.
  - **C5, rešeno u A4 Gate 11** (2026-12-23).
- **B6, prvobitni nalaz (rešen, vidi iznad), zatrpavanje javnim rezervacijama** (A3 Gate 8): jedino ograničenje je 6 zahteva na 15
  minuta po IP adresi, bez dnevnog limita i najdaljeg datuma, a kod IPv6 svaka adresa ima svoj limit.
  Predlog za A4: dnevni limit, IPv6 grupisan po /64. Pažnja: kupci na mobilnoj mreži dele istu adresu.
  Najdalji datum online rezervacije (npr. 60 dana) je Petrova odluka.
- **B4, rešeno u A4 Gate 9** (2026-12-23): lista čekanja je uklonjena. `app.washbook.tech` vodi na prijavu, a
  nov sajt na `washbook.tech` (dizajn B2, vidi `docs/ideje.md`) dolazi kad aplikacija proradi na serveru.
- **Sitno, posle A4 Gate 9:** prijavljen vlasnik ili tablet na adresi `/` i dalje vidi formu za prijavu.
  Strane za kupce (`login/customer`, `register`, `auth/callback`, `profil`) još vode na `/`.
- **Sitno:** `infra/README.md` još kaže da backup nije pokriven i pominje Hetzner (Petar nije dozvolio
  izmenu postojećih `infra/` fajlova).
- **B5, dan rezervacije se ne proverava u API-ju, rešeno u A3 Gate 3** (A2 Gate 11): direktnim pozivom radnik može da
  otkaže prošlu rezervaciju ili veže današnje pranje za sutrašnju. Predlog za A3.
- **Za A3, pregled dana:** prikazati sva otkazivanja posle početka termina, sve „Nije došao“ (sa
  telefonom), nezavršena pranja i sve ispravke, jer kartica prikazuje samo poslednju.
- **Za uputstvo:** vlasnik se ne prijavljuje na zajedničkom tabletu, jer se otkazivanja bez PIN-a tada vode
  kao njegova i ne ulaze u pregled dana.
- **S3, dupli kupac** (A2 Gate 2): dve istovremene prve rezervacije sa istim telefonom na
  različitim boksovima mogu da naprave dva kupca. Posle pilota.
- **S4, cena usluge bez provere, rešeno u A3 Gate 3** (A2 Gate 4, 2026-12-22): `ServicesController` prima bilo koju
  cenu. Usluga skuplja od 1.000.000 RSD ne može da se naplati, a od 100.000.000 početak pranja
  vraća 500. Predlog: rešiti u A3, uz podešavanja perionice.
- **S5, tablica iz online rezervacije se ne proverava** (A2 Gate 4): može da bude ćirilična, a
  pranje prima samo latinicu. Terminal nudi ispravku tablice (rešeno u A2 Gate 9); sama javna
  rezervacija i dalje ne proverava tablicu.
- **S6, `Bays` i `Services` nemaju strani ključ na `Tenants`** (A2 Gate 6): ista porodica kao T8. Token
  nepostojećeg tenanta mogao bi da upiše red bez vlasnika. Nije curenje. Predlog: rešiti uz T8.
- Walk-in UI (`WalkInDialog`) ignoriše `emailSent` iz odgovora (iz P2).
- Panel "Pregled rezervacije" na booking flow-u prikazuje `undefined · …` u redu
  "Kategorija" (viđeno u P2, nije dijagnostikovano).
- Testovi ne pokrivaju: race condition (dva istovremena POST-a na isti termin),
  `GET /reservations`, `PATCH .../status`, `DELETE`, statistiku, auth, customer
  auth, usluge i boksove. A8 (same-day cutoff) se preskače 23:00–00:02 po Beogradu.
- Ostatak P3: inline `toLocaleDateString("sr-Latn-RS", …)` umesto `formatDateSr`
  u `ReservationsView.tsx`, `StatsView.tsx` i `TerminalView.tsx`.

### Iz revizije `IgnoreQueryFilters()` (pilot sprint, Gate 3, 2026-11-12)

Nijedno odstupanje danas ne otvara put za curenje između tenanta. Tabela je u sekciji
probnog sprinta.

- **T1 — `GET /tenants`** (`TenantsController.cs:14`) je anoniman, nema rate limit i
  vraća Id, Name i Slug svih aktivnih tenanta. Podaci tenanta ne cure, ali je to
  javni spisak perionica, što liči na odloženi marketplace. Treba odlučiti da li
  endpoint ostaje. **Provereno 2026-11-12:** koristi ga samo landing strana
  `web/app/page.tsx:14` (server-side fetch, `cache: "no-store"`). Ona prikazuje
  `WashList` sa linkovima `/book/{slug}`, a od polja koristi `id`, `name` i `slug`.
  Odluka je na Petru.
- **T2 — Login baca 500 ako isti email postoji u dva tenanta** (`AuthService.cs:17-18`).
  Login traži korisnika sa `SingleOrDefaultAsync(u => u.Email == …)` preko svih
  tenanata, a jedinstveni indeks je samo `(TenantId, Email)` (`AppDbContext.cs:63`).
  Izuzetak se ne hvata. Danas to sprečava samo provera u `TenantBootstrap` (:100–102).
  To je greška ispravnosti, a ne curenje. **Odluka (Petar, 2026-11-12):** email
  osoblja postaje globalno jedinstven, vidi ADR-031 (predlog). Dev baza je
  proverena: 2 korisnika, 0 duplikata (ni tačnih ni posle `lower()`), 0 emailova sa
  velikim slovima.
- **T3 — Walk-in ide kroz `IgnoreQueryFilters()` u JWT toku** (`ReservationsController.cs`
  :375, 380, 396, 452, kroz `CreateReservationCoreAsync`). Svaki upit ima eksplicitan
  `TenantId`, ali je pravilo iz CLAUDE.md prekršeno. Već je planiran poseban zadatak po
  pravilu plan → potvrda → kod.
- **T4 — Provera konflikta bez `TenantId`** (`ReservationsController.cs:387`). Bezbedno
  je, jer je bay prethodno potvrđen u tenantu i vraća se samo bool. Predlog je dodati
  `r.TenantId == tenantId`, u istom zadatku kao T3.
- **T5 — `POST /auth/refresh`** (`AuthService.cs:39`) traži korisnika po tokenu preko svih
  tenanata, što je bezbedno, jer je token slučajan GUID. Endpoint nema rate limit.
  Izuzetak treba dokumentovati.
- **T6 — Dozvoljeni izuzeci koje treba dokumentovati:** globalne provere jedinstvenosti
  u `TenantBootstrap.cs:91` i `:101` (samo CLI).
- **T8 — `Users` nema strani ključ na `Tenants`** (uočeno u T2 Gate 2,
  2026-11-12). `User.TenantId` nije vezan FK-om, pa baza ne sprečava korisnika sa
  nepostojećim tenantom. Treba ga rešiti u sprintu za lokacije, zajedno sa
  kompozitnim FK-om `Users(LocationId, TenantId)` iz ADR-031.
- **T7 — `FindAsync` u `CustomerAuthController.cs`** (:159, 173, 196, 229) nad
  `CustomerAccount`. Taj entitet nije `ITenantScoped`, pa curenja nema, ali je to
  suprotno pravilu „uvek `FirstOrDefaultAsync`".

---

## Otvorena pitanja

- **Server za A4.** Odlučeno 2026-12-22: Netcup VPS (x64). Naručuje Petar do 30. dec.
- **Resend produkcija (A4).** Emailovi završavaju u spamu; free plan bez
  verifikovanog domena šalje samo na adresu vlasnika naloga. Potrebna SPF/DKIM
  verifikacija `washbook.tech`.
- **Cena pretplate.** Radna pretpostavka iz plana: 30–70 € mesečno po lokaciji;
  proverava se u razgovorima sa perionicama.

---

## Istorija (završeno pre plana od 2026-11-09)

Detalji su u git istoriji i ADR-ovima.

- **Faza 0 i Faza 1.1–1.8:** temelji, rezervacije API, booking flow, terminal,
  dashboard, usluge, customer auth i profil, landing (ADR-001 do ADR-025).
- **P0 — korektnost zavisna od okruženja:** `936e2ff` (uklonjen otvoren
  `POST /auth/register`), `3924047` (uloge i `TenantId`), `04bf85c` (UTC
  normalizacija), `294cb24` (granice dana po Beogradu), `fe93b3e` (datum i vreme
  u web-u po Beogradu).
- **P1 — determinizam dev okruženja:** `2a1c748` (fiksni ID-jevi u dev seed-u).
- **P2 — Result tip i email signal:** `9bb3e59`, `1f5039b`, `388c954`.
- **T1 — test projekat:** `d6df79e`, `34d54d6`, `5cffb47` (ADR-027).
- **Priprema produkcije (kod):** `c7ca862` (CORS iz konfiguracije), `f866bdf`
  (pnpm), `e7d2e36` (migration bundle, `bootstrap-tenant`), `2bd77a0` (prod
  compose, Caddy, uputstvo).
- **2026-11-09:** usvojen plan razvoja, ADR-029, zamenjeni ADR-026 i ADR-028,
  obrisani stari planovi (`d136dcd`).

---

## Ključni fajlovi za novu sesiju

- **Plan** — `docs/plan/WashBook-Plan-razvoja.md`, `docs/plan/WashBook-Plan-testiranja.md`
- **Auth** — `web/lib/customer-auth.ts` i `web/lib/auth.ts` (dva odvojena sistema — ADR-022)
- **API klijent layer** — `web/lib/{api,booking-api,dashboard-api,profile-api}.ts`
- **Datumi** — `web/lib/date-format.ts`, `backend/.../Common/Formatting/SerbianDateFormatter.cs`
- **Design tokens** — `web/app/globals.css` (komentar `/* WashBook tokens */`)
- **Booking flow** — `web/app/book/[slug]/`
- **Worker terminal** — `web/app/terminal/[slug]/`
- **Backend moduli** — `backend/src/WashBookPro.Api/Modules/{Auth,Customers,Reservations,Tenants}/`
- **Backend testovi** — `backend/tests/WashBookPro.Api.Tests/` (ADR-027)
- **Produkcija** — `infra/docker-compose.prod.yml`, `infra/Caddyfile`, `infra/README.md`

---

## Česti razvojni zadaci

| Zadatak | Komanda / URL |
|---------|---------------|
| Pokretanje okruženja | `docker compose up --build -d` iz `/infra/` |
| Backend Scalar API docs | `http://localhost:8080/scalar/v1` |
| pgAdmin | `http://localhost:5050` |
| Backend testovi | `dotnet test` iz `backend/` (traži Docker) |
