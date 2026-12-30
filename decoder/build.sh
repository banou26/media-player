#!/usr/bin/env bash
# Build the optional AVC and HEVC decoder with a WASI SDK and a pinned FFmpeg release.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
dest=${1:?Pass the destination .wasm path}
case "$dest" in /*) ;; *) dest="$PWD/$dest" ;; esac
sdk=${WASI_SDK_PATH:?Set WASI_SDK_PATH to the WASI SDK directory}
export PATH="$sdk/bin:$PATH"
test -x "$sdk/bin/clang"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
archive=${FFMPEG_TAR:-"$here/ffmpeg-9.1.tar.xz"}
if [[ -n "${FFMPEG_TAR:-}" || -f "$archive" ]]; then
  cp "$archive" "$dir/ffmpeg.tar.xz"
else
  curl -fsSL --max-time 300 --retry 2 https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz -o "$dir/ffmpeg.tar.xz"
fi
cd "$dir"
echo '1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433  ffmpeg.tar.xz' | shasum -a 256 -c -
tar -xJf ffmpeg.tar.xz
cd ffmpeg-9.1
# Engines run memory.copy and memory.fill as calls out of the module, which costs more than the few bytes of most copies here.
flags="-O3 -flto -msimd128 -mno-bulk-memory -mno-bulk-memory-opt -fvisibility=hidden"
./configure --target-os=none --arch=wasm32 --enable-cross-compile \
  --cc=clang --ld=clang --ar=llvm-ar --nm=llvm-nm --ranlib=llvm-ranlib --strip=llvm-strip --host-cc=cc \
  --disable-everything --disable-runtime-cpudetect --disable-programs --disable-doc \
  --disable-avfilter --disable-avdevice --disable-swscale --disable-swresample \
  --disable-network --disable-pthreads --disable-w32threads --disable-os2threads \
  --disable-autodetect --disable-debug --disable-shared --enable-static --enable-decoder=h264,hevc \
  --extra-cflags="$flags -D_WASI_EMULATED_SIGNAL -ffunction-sections -fdata-sections" \
  --extra-ldflags=-lwasi-emulated-signal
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
make -j"${JOBS:-4}" libavcodec/libavcodec.a libavutil/libavutil.a

objects=()
for name in packets hevc residual avc avc-bin boundaries; do
  clang $flags -std=gnu17 -DHAVE_AV_CONFIG_H -I. -Wno-pointer-sign -c "$here/$name.c" -o "$name.o"
  objects+=("$name.o")
done
# Linking with -flto pulls in extra C library imports. wasm-opt slows this decoder down.
clang -O3 --no-wasm-opt -mexec-model=reactor "${objects[@]}" -Llibavcodec -Llibavutil -lavcodec -lavutil \
  -lwasi-emulated-signal -lwasi-emulated-process-clocks -lm \
  -Wl,--lto-O3 -Wl,--gc-sections -Wl,--strip-all -Wl,--max-memory=1073741824 -Wl,-z,stack-size=2097152 -o "$dest"
