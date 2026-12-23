#!/usr/bin/env bash
# Vraca bazu iz kopije posle kvara. Upotreba: restore.sh <postgres kontejner> <kopija.dump>
# Pre pokretanja zaustaviti backend. Dosadasnja baza se ne brise: ostaje pod imenom <baza>_staro_<vreme>.
set -euo pipefail
container="$1"; file="$2"; stamp="$(date +%Y%m%d%H%M%S)"
sql() { docker exec "$container" sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -qAtc "$1"' _ "$1"; }
live=$(docker exec "$container" sh -c 'printf %s "$POSTGRES_DB"')
new="${live}_vracanje_$stamp"; old="${live}_staro_$stamp"
[ -s "$file" ] || { echo "GRESKA: kopija $file ne postoji ili je prazna" >&2; exit 1; }
# Potvrda, da se ova skripta ne pokrene greskom umesto restore-test.sh.
echo "PAZNJA: PRAVA baza $live bice zamenjena kopijom $file"
echo "Za samu probu prekinite i pokrenite restore-test.sh."
printf 'Za nastavak upisite ime baze (%s): ' "$live"
read -r answer || answer=""
[ "$answer" = "$live" ] || { echo "Prekinuto, nista nije promenjeno." >&2; exit 1; }
# Prvo se kopija vraca u novu bazu. Ako nije ispravna, prava baza ostaje netaknuta.
sql "create database \"$new\""
trap 'sql "drop database if exists \"$new\""' EXIT
docker exec -i "$container" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$1" --exit-on-error --no-owner' _ "$new" < "$file"
# Obe promene imena idu zajedno ili nijedna. Ne prolaze dok je neko povezan na bazu.
sql "alter database \"$live\" rename to \"$old\"; alter database \"$new\" rename to \"$live\""
trap - EXIT
echo "OK: baza $live je vracena iz $file. Prethodna baza je sacuvana kao $old"
