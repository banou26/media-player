# Cadence video decoder

The optional decoder uses FFmpeg 9.1 under the GNU Lesser General Public License 2.1 or later.
It reads the original colour planes of 8-bit H.264 and 8-bit or 10-bit HEVC for Cadence.
Replace the decoder and worker together. On a seek, the worker tells the decoder which
picture it needs first so the decoder can discard earlier HEVC pictures with missing references.
After a packet or picture fails, the worker discards the decoder and creates a fresh one
on the next read. Resetting the failed instance can leave partial H.264 coefficients behind.

## Reading a picture

If the decoder exports `plane`, a worker can call `receive(first, 1)` to accept separate
Y, U and V planes. For a returned index at or above `first`, check `picture()` first.
It gives the start of one packed picture, or zero when the rows are tight but the
planes have gaps between them. In that case `plane(0)`, `plane(1)` and `plane(2)`
give the three starts. Read only visible samples, before the next receive or reset.
Calling `receive(first)` still returns packed pictures, as do frames with padded rows.

## Corresponding source

[Download all decoder sources and build files](https://player.fkn.app/cadence/decoder-source.zip).
The ZIP includes the original FFmpeg archive, the Cadence source files, build scripts and notices.
The npm package includes the same files except for the upstream archive, which the script can download.

- [Unmodified FFmpeg 9.1 archive](https://player.fkn.app/cadence/ffmpeg-9.1.tar.xz)
- [LGPL 2.1](https://player.fkn.app/cadence/COPYING.LGPLv2.1) and [FFmpeg notices](https://player.fkn.app/cadence/LICENSE.md)
- [Packet and picture adapter](https://player.fkn.app/cadence/packets.c)
- [8-bit H.264 prediction, weighting and deblocking of intra and inter luma and chroma](https://player.fkn.app/cadence/avc.c)
- [H.264 arithmetic decoding (CABAC)](https://player.fkn.app/cadence/avc-bin.c)
- [8-bit and 10-bit HEVC motion compensation, filtering and transforms](https://player.fkn.app/cadence/hevc.c) and [coefficient reader](https://player.fkn.app/cadence/residual.c)
- [HEVC deblocking strengths](https://player.fkn.app/cadence/boundaries.c)
- [Build script](https://player.fkn.app/cadence/build.sh) and [template preparation](https://player.fkn.app/cadence/templates.sh)

### Changes to FFmpeg

Cadence modifies four files in the temporary build directory. The original archive stays intact.
Each generator marks its output with the date and a description of the change. The HEVC
prediction changes are dated 2026-12-31 and the other three changes are dated 2026-12-30.

- [macroblock.awk](https://player.fkn.app/cadence/macroblock.awk) modifies `libavcodec/h264_mc_template.c`
  to use [whole.h](https://player.fkn.app/cadence/whole.h) for eligible 16 by 16 H.264 blocks
  with whole-sample motion on all three planes.
- [predict.awk](https://player.fkn.app/cadence/predict.awk) modifies `libavcodec/hevc/hevcdec.c`
  to use [paired.h](https://player.fkn.app/cadence/paired.h) for HEVC prediction. It fills rows
  of the prediction grids and writes motion fields four at a time when the row width allows it.
  It also copies or averages whole-sample predictions across three planes for eligible 32 by 32
  and 64 by 64 blocks, or averages individual planes.
- [edges.awk](https://player.fkn.app/cadence/edges.awk) modifies `libavcodec/h264_slice.c`
  to use [avc-edges.h](https://player.fkn.app/cadence/avc-edges.h) to skip filtering eligible H.264
  blocks with zero edge strengths after saving the border for the next row.
- [rows.awk](https://player.fkn.app/cadence/rows.awk) modifies `libavcodec/videodsp_template.c`
  to use [rows.h](https://player.fkn.app/cadence/rows.h) for clipped row copies during H.264 and HEVC
  border extension. FFmpeg still clips the region and repeats the border pixels.

The build also links the H.264 and HEVC routines above in place of selected FFmpeg routines.
The modified files, headers, generators and replacement routines use the same LGPL 2.1 or later terms.

For HEVC blocks with default weights and zero offset, the decoder uses the unweighted
prediction filters. It copies whole samples directly when the source and destination
blocks are disjoint.

## Rebuild

Extract [WASI SDK 27](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-27)
and set `WASI_SDK_PATH` to the absolute path of its directory. With Bash, awk, make, a host
C compiler, tar with xz support and shasum available, run the following from the extracted ZIP.

```sh
bash build.sh "$PWD/cadence-video.wasm"
```

The script checks the SHA-256 of the archive beside it before extraction. If it is missing,
the script downloads the same archive from FFmpeg and verifies it.
Set `FFMPEG_TAR` to use a local archive elsewhere.

To use a modified build, serve the resulting file from the player's origin and pass
its URL as `decoderUrl` to `useCadence` or `attachCadence`.
