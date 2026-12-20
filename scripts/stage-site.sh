#!/usr/bin/env bash
# Copies only the files the public website needs into _site/ for deployment.
# Original product photos (jpg/png/gif) are left out when their optimized
# -full.webp copy exists: the site never links to them, and the originals stay
# in the repository for the CMS.
set -euo pipefail
OUT="${1:-_site}"
rm -rf "$OUT"
mkdir -p "$OUT"

for f in index.html index.css app.js sw.js manifest.json \
         products.json products.min.json categories.json catalog-version.json; do
  [ -f "$f" ] && cp "$f" "$OUT/"
done
cp -r admin "$OUT/"

shopt -s nocasematch
skipped=0
while IFS= read -r -d '' f; do
  if [[ "$f" =~ ^assets/products/(.+)\.(jpe?g|png|gif)$ ]] && [ -f "assets/products/${BASH_REMATCH[1]}-full.webp" ]; then
    skipped=$((skipped + 1))
    continue
  fi
  mkdir -p "$OUT/$(dirname "$f")"
  cp "$f" "$OUT/$f"
done < <(find assets -type f -print0)

echo "Staged site in $OUT ($(du -sh "$OUT" | cut -f1)); left out $skipped original photos."
