#!/usr/bin/env bash
# Dnevna kopija baze. Upotreba: backup.sh <postgres kontejner> <folder za kopije> [broj dana, 14]
set -euo pipefail
container="$1"; dir="$2"; keep="${3:-14}"
umask 077
mkdir -p "$dir"
file="$dir/washbook-$(date +%Y%m%d-%H%M%S).dump"
trap 'rm -f "$file.part"' EXIT
docker exec "$container" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$file.part"
# Nepotpuna kopija se ne racuna: cita se cela, sa svim podacima, a ne samo spisak sadrzaja.
docker exec -i "$container" pg_restore -f /dev/null < "$file.part"
mv "$file.part" "$file"
# Brisu se samo stare kopije koje je napravila ova skripta, i to tek posle uspesne nove.
find "$dir" -maxdepth 1 -type f -name 'washbook-????????-??????.dump' -mtime "+$keep" -delete
echo "OK $file $(wc -c < "$file") bajtova"
