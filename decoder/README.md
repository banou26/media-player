# Cadence video decoder

The optional decoder uses FFmpeg 9.1 under the GNU Lesser General Public License 2.1 or later.
It reads the original colour planes of 8-bit H.264 and 8-bit or 10-bit HEVC for Cadence.
Replace the decoder and worker together. On a seek, the worker tells the decoder which
picture it needs first so the decoder can discard earlier HEVC pictures with missing references.
After a packet or picture fails, the worker discards the decoder and creates a fresh one
on the next read. Resetting the failed instance can leave partial H.264 coefficients behind.

## Corresponding source

- [Unmodified FFmpeg 9.1 archive](https://player.fkn.app/cadence/ffmpeg-9.1.tar.xz)
- [LGPL 2.1](https://player.fkn.app/cadence/COPYING.LGPLv2.1) and [FFmpeg notices](https://player.fkn.app/cadence/LICENSE.md)
- [Packet and picture adapter](https://player.fkn.app/cadence/packets.c)
- [H.264 prediction, deblocking and weighting](https://player.fkn.app/cadence/avc.c)
- [H.264 arithmetic decoding (CABAC)](https://player.fkn.app/cadence/avc-bin.c)
- [HEVC vector operations](https://player.fkn.app/cadence/hevc.c) and [coefficient reader](https://player.fkn.app/cadence/residual.c)
- [Build script](https://player.fkn.app/cadence/build.sh)

The build links the H.264 and HEVC routines above in place of selected FFmpeg routines.
They use the same LGPL 2.1 or later terms. The npm package includes all five C files,
notices and the build script. The FFmpeg archive stays unmodified.

## Rebuild

Extract [WASI SDK 27](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-27)
and set `WASI_SDK_PATH` to the absolute path of its directory. From the directory with the
C files and script, run `bash build.sh "$PWD/cadence-video.wasm"`. The script uses the
archive beside it or downloads it from FFmpeg and checks its SHA-256 before extraction.
Set `FFMPEG_TAR` to use a local archive elsewhere.

To use a modified build, serve the resulting file from the player's origin and pass
its URL as `decoderUrl` to `useCadence` or `attachCadence`.
