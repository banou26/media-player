# Cadence video decoder

The optional 1080p H.264 and HEVC decoder uses unmodified FFmpeg 7.1.3 under LGPL 2.1 or later.
See [the license](COPYING.LGPLv2.1) and [upstream notices](LICENSE.md).
The [corresponding source archive](https://player.fkn.app/cadence/ffmpeg-7.1.3.tar.xz),
[adapter](https://player.fkn.app/cadence/packets.c) and [build script](https://player.fkn.app/cadence/build.sh)
are served with the player. The npm package includes the adapter and build script.

With the WASI SDK 27 extracted, set WASI_SDK_PATH to the SDK directory. From this directory run
`bash build.sh "$PWD/cadence-video.wasm"`. The script checks the hash of the upstream download.
Set FFMPEG_TAR to a local copy of the archive to build offline. Use the resulting file as
the decoder URL in the host to run a modified decoder.
