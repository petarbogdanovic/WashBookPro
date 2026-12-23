#!/usr/bin/env bash
# Proba vracanja u privremenu bazu; prava baza se samo cita. Upotreba: restore-test.sh <postgres kontejner> <kopija.dump>
set -euo pipefail
container="$1"; file="$2"; probe="restore_proba_$(date +%s)"
sql() { docker exec "$container" sh -c 'psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -Atc "$2"' _ "$1" "$2"; }
live=$(docker exec "$container" sh -c 'printf %s "$POSTGRES_DB"')
counts="select table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1"
sql postgres "create database $probe" > /dev/null
trap 'sql postgres "drop database $probe" > /dev/null' EXIT
docker exec -i "$container" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$1" --exit-on-error --no-owner' _ "$probe" < "$file"
a=$(sql "$live" "$counts"); b=$(sql "$probe" "$counts")
echo "$b"
if [ "$a" = "$b" ]; then echo "OK: kopija ima isti broj redova kao prava baza"; else echo "RAZLIKA (ocekivana samo ako je bilo upisa posle kopije):"; diff <(echo "$a") <(echo "$b") || true; exit 1; fi
