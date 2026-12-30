#!/usr/bin/env bash
# Apply the Cadence changes in the extracted FFmpeg directory.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

# Reuse FFmpeg's per-file flags and object order. Keep line numbers stable after the change notice.
generate() {
  local file=$1 script=$2
  mv "$file" "$file.in"
  printf '/* Modified by Cadence on 2026-12-30 using %s. */\n#line 1\n' "$script" > "$file"
  awk -f "$here/$script" "$file.in" >> "$file"
}
cp "$here/paired.h" libavcodec/hevc/
generate libavcodec/hevc/hevcdec.c predict.awk
cp "$here/whole.h" libavcodec/
generate libavcodec/h264_mc_template.c macroblock.awk
