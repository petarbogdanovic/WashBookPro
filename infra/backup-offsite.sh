#!/bin/sh
# Salje kopije baze van servera, sifrovano. Upotreba: backup-offsite.sh <folder sa kopijama> <rclone odrediste>
# Odrediste mora da bude rclone "crypt" (npr. washbook-tajno:), da kopije budu sifrovane pre slanja.
# Skripta na odredistu nista ne brise.
set -eu
dir="$1"; remote="$2"; name='washbook-????????-??????.dump'
# Provera ide pre slanja: podaci kupaca ne smeju da odu nesifrovani.
config="$(rclone config show "${remote%%:*}" 2>/dev/null || true)"
if ! printf '%s\n' "$config" | grep -qx 'type = crypt' ||
   printf '%s\n' "$config" | grep -qix 'no_data_encryption = true'; then
  echo "GRESKA: $remote nije sifrovano rclone odrediste, nista nije poslato" >&2; exit 1
fi
if [ -z "$(find "$dir" -maxdepth 1 -type f -name "$name" -mtime -1)" ]; then
  echo "GRESKA: u $dir nema kopije iz poslednja 24 sata" >&2; exit 1
fi
rclone copy "$dir" "$remote" --max-depth 1 --include "$name" --immutable
# Poredi sadrzaj, ne samo imena. Ne prolazi ako odrediste nije sifrovano.
rclone cryptcheck "$dir" "$remote" --max-depth 1 --include "$name" --one-way
echo "OK: kopije su na odredistu $remote"
