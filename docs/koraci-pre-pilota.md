# Koraci pre pilota (radi Petar)

Spisak onoga što ne može da se uradi u kodu, do Kapije A → B. Plan i rokovi su u
[`plan/WashBook-Plan-razvoja.md`](plan/WashBook-Plan-razvoja.md); ako se nešto razlikuje, važi plan.

**Prvo pravnik i server**, jer zavise od drugih i mogu da kasne zbog praznika.

Lozinke i ključevi se ne upisuju ovde, ne šalju u razgovoru i ne stavljaju u repo. Čuvaju se u menadžeru lozinki.

---

## Bez servera, može odmah

### 1. Pravna provera

- [ ] Poslati pravniku tekst obaveštenja o podacima: `web/app/book/[slug]/privatnost/privacyText.ts`
- [ ] Pitati:
  - da li je tekst dovoljan i da li treba navesti hosting i Backblaze (šifrovane kopije baze)
  - koliko dugo se čuvaju podaci i kopije
  - da li treba ugovor o obradi podataka između WashBook-a i perionice
  - kako pisano obavestiti radnike o novoj evidenciji
- [ ] Odgovore preneti u tekst na sajtu (izmena u kodu)

### 2. Pisani dogovor o pilotu sa drugom

Jedna strana, potpisuju oba:

- [ ] trajanje pilota (po planu najranije od 25. januara 2027) i besplatni period
- [ ] šta se meri: broj pranja, razlika između sistema i kase, broj online rezervacija
- [ ] ko vidi podatke
- [ ] sveska na lokaciji kao rezerva ako sistem ne radi

Ako pilot ide u perionici koja već radi, pre prvog dana zapisati početno stanje
([plan testiranja](plan/WashBook-Plan-testiranja.md), poglavlje 6):

- [ ] prosečan broj pranja dnevno i nedeljno
- [ ] koliko drug misli da gubi mesečno i na osnovu čega
- [ ] koliko kupaca zakazuje telefonom, a koliko dolazi bez najave
- [ ] koliko se čeka u gužvi

### 3. Razgovori sa tri perionice

Pitanja su u [planu testiranja](plan/WashBook-Plan-testiranja.md), poglavlje 9. Aplikacija se ne pokazuje dok
se ne čuju njihovi problemi.

- [ ] Perionica 1
- [ ] Perionica 2
- [ ] Perionica 3

### 4. Resend (mejlovi kupcima)

- [ ] Na resend.com: Domains → Add Domain, `washbook.tech`, region `eu-west-1`
- [ ] Prikazane zapise prepisati u DNS panel domena. Ako panel sam dodaje domen, u ime ide samo deo ispred
      njega, na primer `send` ili `resend._domainkey`
- [ ] Verify. Obično je gotovo za 15 minuta, ali može da potraje

### 5. Backblaze (kopije baze van servera)

- [ ] Nalog u regionu **EU Central**. Bira se ispod dugmeta za registraciju i kasnije ne može da se promeni
- [ ] Prijava u dva koraka
- [ ] **Privatan** bucket
- [ ] Application Key samo za taj bucket. Prikazuje se jednom, pa ga odmah sačuvati

### 6. Mejl adresa

- [ ] U panelu domena potražiti „Email Forwarding“ i proslediti `kontakt@washbook.tech` na lični mejl. Nije
      potvrđeno da ga paket domena ima; ako ga nema, treba drugo rešenje

---

## Server, naručiti do 30. decembra

### 7. Netcup

- [ ] Naručiti VPS **x64** (ne ARM), lokacija u Evropi. Predlog je 8 GB memorije, jer se aplikacija gradi na
      samom serveru; to je procena, nije mereno. Cenu i trajanje ugovora proveriti pre plaćanja
- [ ] Instalirati Ubuntu 24.04

### 8. DNS

Odmah po dobijanju IP adrese, jer promena može da kasni i do 11 sati:

- [ ] **A** zapis `app` → IP servera
- [ ] **A** zapis `api` → IP servera
- [ ] Bez AAAA zapisa

### 9. Google prijava kupaca

U Google Cloud Console:

- [ ] Authorized redirect URI: `https://api.washbook.tech/auth/google/callback`
- [ ] Authorized JavaScript origin: `https://app.washbook.tech`

### 10. Puštanje

Redom po [`infra/PUSTANJE-I-BACKUP.md`](../infra/PUSTANJE-I-BACKUP.md):

- [ ] Puštanje sistema i prva perionica
- [ ] UptimeRobot na 5 minuta: `https://api.washbook.tech/health`
- [ ] Dnevna kopija baze, kopija na Backblaze-u i **probano vraćanje**
- [ ] Mejl potvrde stiže u inbox, ne u spam
- [ ] Provera na pravom tabletu
- [ ] Provera na pravom telefonu preko QR koda, prvo iPhone
- [ ] Odštampano uputstvo za radnike (`uputstvo-za-radnike.pdf`) i QR kod za pult

---

Posle ovoga: Kapija A → B, pa suva proba B0 (11. – 17. januar 2027), scenariji S1–S12 u planu testiranja, poglavlje 5.
