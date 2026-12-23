# Puštanje u rad i backup

Redosled za prvo puštanje na `washbook.tech`, dnevna kopija baze i vraćanje posle kvara.
Same komande za podizanje sistema su u `README.md`. Sve komande ispod se pokreću iz `infra/` na serveru.

---

## 1. Pre puštanja

- [ ] Server: Netcup VPS, x64, Ubuntu 24.04. Docker i firewall po `README.md`, odeljci 2.1 i 2.2.
- [ ] DNS: **A** zapisi za `app.washbook.tech` i `api.washbook.tech` pokazuju na IP servera.
- [ ] DNS: **nema AAAA zapisa** za `api.washbook.tech`. Iza Dockera bi svi IPv6 posetioci mogli da
      dele jedan limit prijava i rezervacija (nalaz C2 u `docs/PROJECT_STATE.md`).
- [ ] Resend: domen je potvrđen (SPF i DKIM). Bez toga kupci ne dobijaju mejl potvrde.
- [ ] Sentry: ključevi su upisani u `.env.prod`.
- [ ] Pravna provera teksta o privatnosti je gotova. Proveriti i da li tekst treba da navede Backblaze
      (šifrovane kopije sa podacima kupaca) i koliko dugo se te kopije čuvaju.

## 2. Puštanje

1. `README.md`, odeljci 2.3 do 2.5: konfiguracija i pokretanje.
2. `README.md`, odeljak 3: prva perionica, vlasnik i nalog tableta. Posle toga obrisati `bootstrap.env`.
3. `README.md`, odeljak 5: provera sajta, prijave i rezervacije.
4. Vlasnik u aplikaciji unosi boksove, usluge sa cenama, radno vreme, radnike i njihove PIN-ove.
5. Na pravom tabletu: jedno probno pranje od početka do naplate, pa ga vlasnik stornira.
6. Mobilnim telefonom, bez Wi-Fi mreže: skenirati QR kod, zakazati termin, proveriti mejl i otkazati ga.
7. Uključiti praćenje rada servera za `https://api.washbook.tech/health` (na primer na 5 minuta).
8. Uključiti dnevnu kopiju baze (odeljak 3) i **odmah probati vraćanje** (odeljak 4).

## 3. Dnevna kopija baze

`backup.sh` pravi kopiju, proverava da može cela da se pročita i čuva poslednjih 14 dana.

Ime Postgres kontejnera:

```
docker compose -f docker-compose.prod.yml --env-file .env.prod ps postgres
```

Probno pokretanje (umesto `KONTEJNER` upisati ime iz prethodne komande):

```
bash backup.sh KONTEJNER "$HOME/washbook-kopije"
```

Svake noći u 03:30. Otvoriti `crontab -e` i dodati red, sa punom putanjom do repoa:

```
30 3 * * * bash /PUTANJA/washbook/infra/backup.sh KONTEJNER "$HOME/washbook-kopije" 2>&1 | logger -t washbook-backup
```

Jednom nedeljno proveriti da nove kopije stižu:

```
ls -lt "$HOME/washbook-kopije" | head
journalctl -t washbook-backup --since "7 days ago"
```

### Kopije van servera (Backblaze B2)

Kopija na istom serveru ne pomaže ako server nestane. Zato `backup-offsite.sh` svake noći šalje kopije
na Backblaze B2. Sadrže imena, telefone i mejlove kupaca, pa se šifruju na serveru, pre slanja.

1. Na Backblaze-u: nalog u regionu **EU Central**, sa prijavom u dva koraka. Napraviti **privatan** bucket
   i ključ (Application Key) koji važi samo za taj bucket.
2. Na serveru: `sudo apt install rclone`, pa `rclone config`. Napraviti dva odredišta:
   - `washbook-b2`, tip `b2`, sa ključem iz prethodnog koraka
   - `washbook-tajno`, tip `crypt`, odredište `washbook-b2:IME-BUCKETA`, sa dve jake lozinke
3. **Obe lozinke odmah sačuvati u menadžeru lozinki.** Bez njih kopije ne mogu da se pročitaju, a na
   Backblaze-u ne postoji način da se vrate.
4. Probati, pa na sajtu Backblaze-a proveriti da su se pojavili fajlovi sa nečitljivim imenima:

   ```
   sh backup-offsite.sh "$HOME/washbook-kopije" washbook-tajno:
   ```

5. U `crontab -e` dodati drugi red, pola sata posle kopije baze:

   ```
   0 4 * * * sh /PUTANJA/washbook/infra/backup-offsite.sh "$HOME/washbook-kopije" washbook-tajno: 2>&1 | logger -t washbook-backup
   ```

Skripta ne šalje ništa ako odredište nije šifrovano, i javlja grešku ako nema kopije iz poslednja 24
sata. Na Backblaze-u ništa ne briše, pa stare kopije povremeno obrisati ručno.

Preuzimanje kopija na nov server (posle koraka 2, sa **istim** lozinkama):

```
rclone copy washbook-tajno: "$HOME/washbook-kopije"
```

Uz kopiju baze čuvati i `.env.prod`, odvojeno i na sigurnom (na primer u menadžeru lozinki). Bez
njega novi server ne može da se podigne sa istim podešavanjima.

## 4. Proba vraćanja

Jednom mesečno i pre svakog većeg ažuriranja. Prava baza se samo čita, a privremena se na kraju briše:

```
bash restore-test.sh KONTEJNER "$HOME/washbook-kopije/washbook-GGGGMMDD-HHMMSS.dump"
```

Na kraju treba da piše `OK`. `RAZLIKA` je očekivana samo ako je posle kopije bilo novih upisa.

## 5. Vraćanje posle kvara

Podaci upisani posle poslednje kopije se gube, pa ih treba uneti ponovo iz sveske.

1. Zaustaviti backend, da niko ne upisuje. Baza mora da ostane upaljena:

   ```
   docker compose -f docker-compose.prod.yml --env-file .env.prod stop backend
   ```

2. Vratiti bazu:

   ```
   bash restore.sh KONTEJNER "$HOME/washbook-kopije/washbook-GGGGMMDD-HHMMSS.dump"
   ```

   Skripta traži da se upiše ime baze, jer menja **pravu** bazu. Za probu služi `restore-test.sh`
   (odeljak 4). Ako je kopija neispravna ili je neko povezan na bazu, skripta staje i prava baza ostaje kakva je
   bila. Kad uspe, prethodna baza ostaje sačuvana pod imenom `…_staro_…`.

3. Pustiti migracije i sistem:

   ```
   docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm migrate
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d
   ```

4. Proveriti prijavu, današnja pranja i jednu rezervaciju. Prethodnu bazu obrisati ručno tek kad je
   sigurno da više ne treba.

**Nov server:** odeljak 2 iz `README.md`, ali kad se baza pokrene, preuzeti kopije sa Backblaze-a
(odeljak 3) i uraditi korake 2 do 4 odavde. Prva perionica se tada ne pravi ponovo, jer je već u kopiji.
Na kraju ponovo uključiti **oba** noćna reda u `crontab -e` (odeljak 3), jer se ne prenose sa starog servera.
