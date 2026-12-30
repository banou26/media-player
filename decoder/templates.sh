#!/usr/bin/env bash
# Apply the Cadence changes in the extracted FFmpeg directory.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

# Reuse FFmpeg's per-file flags and object order. Each generator adds its own dated notice.
generate() {
  local file=$1 script=$2 header=$3
  cp "$here/$header" "${file%/*}/"
  mv "$file" "$file.in"
  awk -f "$here/$script" "$file.in" > "$file"
}
generate libavcodec/hevc/hevcdec.c predict.awk paired.h
generate libavcodec/h264_mc_template.c macroblock.awk whole.h
generate libavcodec/h264_slice.c edges.awk avc-edges.h
generate libavcodec/videodsp_template.c rows.awk rows.h
