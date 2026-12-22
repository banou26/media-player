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
if [[ -n "${FFMPEG_TAR:-}" ]]; then
  cp "$FFMPEG_TAR" "$dir/ffmpeg.tar.xz"
else
  curl -fsSL --max-time 300 --retry 2 https://ffmpeg.org/releases/ffmpeg-7.1.3.tar.xz -o "$dir/ffmpeg.tar.xz"
fi
cd "$dir"
echo 'f0bf043299db9e3caacb435a712fc541fbb07df613c4b893e8b77e67baf3adbe  ffmpeg.tar.xz' | shasum -a 256 -c -
tar -xJf ffmpeg.tar.xz
cd ffmpeg-7.1.3
./configure --target-os=none --arch=wasm32 --enable-cross-compile \
  --cc=clang --ld=clang --ar=llvm-ar --nm=llvm-nm --ranlib=llvm-ranlib --strip=llvm-strip --host-cc=cc \
  --disable-everything --disable-asm --disable-runtime-cpudetect --disable-programs --disable-doc \
  --disable-avfilter --disable-avdevice --disable-avformat --disable-swscale --disable-swresample \
  --disable-postproc --disable-network --disable-pthreads --disable-w32threads --disable-os2threads \
  --disable-autodetect --disable-debug --disable-shared --enable-static --enable-decoder=h264,hevc \
  --extra-cflags="-O3 -msimd128 -mbulk-memory -D_WASI_EMULATED_SIGNAL -fvisibility=hidden -ffunction-sections -fdata-sections" \
  --extra-ldflags=-lwasi-emulated-signal
make -j"${JOBS:-4}" libavcodec/libavcodec.a libavutil/libavutil.a
clang -O3 -msimd128 -mbulk-memory -fvisibility=hidden -I. -mexec-model=reactor \
  "$here/packets.c" -Llibavcodec -Llibavutil -lavcodec -lavutil -lwasi-emulated-signal -lwasi-emulated-process-clocks -lm \
  -Wl,--gc-sections -Wl,--strip-all -Wl,--max-memory=1073741824 -Wl,-z,stack-size=2097152 -o "$dest"
