#!/usr/bin/env bash
# Packs Poly Haven (CC0) 1k textures into two 512 px vertical strips (albedo, GL normal)
# that the building/rock shader loads as texture arrays. Layer order matters (see
# src/game/materials.ts): plaster, stone, roof tiles, wood, broken rock, mossy rock.
# Usage: scripts/assets/pack-textures.sh <download dir> <out dir>
# Download: https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/<id>/<id>_{diff,nor_gl}_1k.jpg
set -euo pipefail
src=$1; out=$2
ids=(clay_plaster castle_wall_slates clay_roof_tiles_02 brown_planks_03 rock_face mossy_rock)
tmp=$(mktemp -d)
for m in diff nor_gl; do
  ins=(); f=""; st=""; i=0
  for id in "${ids[@]}"; do
    ins+=(-i "$src/${id}_${m}.jpg")
    f+="[${i}:v]scale=512:512:flags=lanczos[s${i}];"; st+="[s${i}]"; i=$((i+1))
  done
  ffmpeg -y -loglevel error "${ins[@]}" -filter_complex "${f}${st}vstack=inputs=${i}" "$tmp/$m.png"
done
cwebp -quiet -q 82 "$tmp/diff.png" -o "$out/materials-albedo.webp"
cwebp -quiet -q 90 "$tmp/nor_gl.png" -o "$out/materials-normal.webp"
rm -rf "$tmp"
