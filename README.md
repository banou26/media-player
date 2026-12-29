

# @banou/media-player

A React video player for files the browser cannot open on its own. It takes a `read(offset, size)` and
a byte length, remuxes into fragmented MP4 as it plays through [libav-wasm](https://github.com/banou26/libav-wasm),
and renders ASS/SSA subtitles with jassub. Nothing is downloaded up front, so it plays a 4 GB MKV over
HTTP range requests, out of a torrent, off a local disk, or out of anything else that can answer for a
byte range.

Playback state runs on [video.js v10](https://github.com/videojs/v10). None of its skin is used: the
chrome here is its own.

## The app at [player.fkn.app](https://player.fkn.app)

Open files to start playing, or add a folder to browse it first. A folder grant is read-only.
The library keeps the folder structure, pairs subtitles such as `Film.en.srt` with `Film.mkv`,
and lists music by track, artist, album or genre. Refresh a folder to pick up disk changes.

The library button beside the title opens a browser next to the picture. The back arrow returns
to the full library with a mini player. Drag items to the queue, or use **Play next** or **Add to
queue**. The queue is independent of the saved playlist. It goes on by itself, past entries that
cannot be played. Drag entries to reorder them, use the
playlist menu to rename or export a list, and **Add** to import an M3U file. Import matches local paths against files
already in the library, also when another program or computer wrote them. Open web links directly for range-readable media,
native formats or HLS.
The remote site must allow the browser to read the media.

When you create or rename a playlist, the app finishes saving before it shows the new name
in the library or in another open tab. If the save fails, you can still use the playlist in
the current tab. A warning tells you that reloading may lose the change.

The app stores the catalogue, playlists, saved moments and optional progress on this device
in the browser's origin private file system (OPFS). Browsers without support for writing to
OPFS use IndexedDB instead. Native file and directory handles are stored separately in IndexedDB.
The player's settings (subtitle look, languages, volume, sound and picture)
are kept in this browser and, once someone signs in, in one encrypted file of their FKN account, which the website,
the installed app and [the apps that embed the player](#in-another-fkn-app) share. Local media stays on disk. Browsers with the File System
Access pickers can renew access after reload. Other browsers provide a snapshot through the file
or folder input, so choose it again to reconnect. **Settings** has controls for clearing history
and the library. On browsers that support installed web app file handlers, the installed app
can also receive a batch of files through **Open with**.

These features belong to the standalone site. The React component and engine do not access the
app's catalogue, file handles or storage.

## The FKN package

[Open Media Player on FKN](https://fkn.app/app/npm:@banou/media-player) or
[view the listing](https://fkn.app/package/npm:@banou/media-player). The app and library ship
together in `@banou/media-player`. FKN loads the browser app through `main`. JavaScript imports
use `exports`, and TypeScript resolves the same library declarations as before.

The package and website have separate browser storage. FKN opens the app in a frame, where the
folder picker can provide a snapshot. Choose that folder again after a reload to reconnect the
playlist. Opening external media is subject to the site's policies and FKN's network permissions.

When playback or a thumbnail needs libav, the packaged app reads the selected WebAssembly file
from the signed package. The workers share that copy for the lifetime of the page. Opening the
empty library or playing music doesn't require a video decoder download.

To test the package locally, run `npm run fixtures`, `npm run build:package` and
`npm run check:package`. The check extracts the npm tarball, imports the public library entries
and plays local media from the packaged files in an isolated frame. Only the release workflow
signs the public package. It verifies the signed archive before publishing and verifies the
published files against the same public key list.

## Usage

```tsx
import MediaPlayer from '@banou/media-player'

<MediaPlayer
  read={(offset, size) => Promise<ArrayBuffer>}
  size={fileByteLength}
  publicPath="/"
  libavWorkerUrl="/libav-worker.js"
  jassubWorkerUrl={jassubWorkerUrl}
  jassubWasmUrl={jassubWasmUrl}
  jassubWasmWorkerUrl={jassubWasmWorkerUrl}
  jassubLegacyWasmUrl={jassubLegacyWasmUrl}
  jassubLegacyWasmWorkerUrl={jassubLegacyWasmWorkerUrl}
  defaultFontUrl={defaultFontUrl}
  cjkFontUrl={cjkFontUrl}
  title="episode.mkv"
  autoplay
/>
```

`read` and `size` travel together: pass both or neither. With neither, the player renders its chrome
over a black frame and waits, which is the empty state.

Safari starts a video by itself, with sound, only on an element that a tap has loaded or played. A file out of a picker,
or a link that takes a moment to answer, comes too late for that. So where `autoplay` is on, call `allowAutoplay` in the
tap, before anything is awaited:

```tsx
import { allowAutoplay } from '@banou/media-player'

<button onClick={() => {
  allowAutoplay()
  void chooseFile().then(open)
}}>Open file</button>
```

It allows a player that waits for its file in the page, and keeps one video element for those that come later: each takes
it while no other has it. The films after the first start by themselves too, however late they come, and Apple's full screen
player stays open from one to the next, also where each has a player of its own. For a song that your app plays itself
through `media`, `allowAutoplay('audio')` returns the element.

The package's types need `"moduleResolution": "bundler"` in your `tsconfig.json`.

Local playback and `startPlayback` accept `videoDecode`. The default, `'auto'`, uses native MSE
when the video can be muxed and decoded. Otherwise libav decodes supported 8-bit and 10-bit
planar video and draws it on a canvas via WebGL2 or 2D. Use `'passthrough'` to require native
playback or `'software'` to force the canvas. Software support depends on the decoders in the
deployed worker and WASM. Serve all three assets from the same libav-wasm build.

In software mode the video element remains the clock, with audio-only MSE, and silent AAC for
video-only files and where the sound begins after the picture or ends before it. Its intrinsic
video dimensions are zero, or 16 by 16 once Firefox has found no sound output: only beside a
picture does it play sound on in silence, so playback adds a black one. Engine users should mount
the video in a positioned box that it fills, with the subtitle layer above it. Playback inserts and
removes the picture canvas next to the video. The React player handles this layout automatically. A
browser keeps the screen on for a video but not for a canvas, so playback holds a screen wake lock
while such a film plays in a page that is seen. An iframe of another origin needs
`allow="screen-wake-lock"` for it.

`inputToRemuxerInput` gives a `read` and a `length`, which the player takes as `size`, for a `Blob`/`File`, a URL
(probed for its length over a range request), or your own reader:

```tsx
import MediaPlayer, { inputToRemuxerInput } from '@banou/media-player'

const { read, length, readsDownload } = await inputToRemuxerInput({ blob: file })
// or { url: 'https://example.com/episode.mkv' }, or { length, read }
const source = { read, size: length, readsDownload }

<MediaPlayer {...source} {...playerAssets} />
```

A URL's source comes back with `readsDownload: true`, which the player takes beside `read` and `size`: each read of
it is a download, so the volume normalizer then analyses the audio playback fetched rather than fetching the file
again.

Its `read` leaves a server that answers 429 or 503 alone, for longer after each refusal. Meanwhile it fails at once, and
the player goes on by itself once the server gives again. An error of your own reader with such a `status` says the same,
and is waited for up to a minute while a film is opened.

`usePlayer` reads and drives playback state from anywhere inside a `MediaPlayer`. It is the only hook
the chrome uses: the built-in video.js state and this player's own source state (tracks, thumbnails,
indexes, readiness) live on one store, so there is no second context to reach for.

```tsx
import { usePlayer } from '@banou/media-player'

const paused = usePlayer((state) => state.paused)          // subscribes to that field
const player = usePlayer()                                  // no selector: the store, no subscription
player.play()
```

`useSeekThumbnails` and `usePictureInPicture` are exported for reuse outside the bundled chrome.

`useSeekThumbnails` returns `{ thumbnails, requestThumbnail }`. Previews are generated from the start
of the file to the end, which is right until somebody points at the seekbar: `requestThumbnail(time)`
moves the preview covering `time` to the front of that queue, and the walk carries on behind it from
wherever it had got to. Pass `undefined` when the pointer leaves. The bundled seekbar calls it for
you, so this is only for a chrome you draw yourself. It cannot interrupt a decode already in flight,
so the wait is the tail of that one rather than the whole backlog. While the film still fills its
buffer from a slow source, the player makes only the preview that is asked for.

`downloadedRanges` paints byte spans you already hold onto the seekbar, mapped through the keyframe
index rather than by percentage, because a file's download progress is not its playback progress:
containers carry headers, fonts and attachments that occupy no time at all.

### The assets your app has to serve

The workers and the wasm are fetched at runtime from urls you provide, never from anything this
package resolves for itself. libav's are plain files, to copy out of `node_modules` or to import as
urls. jassub's cannot be copied and have to be built by your bundler; see below. `src/asset-urls.ts` is
the worked example for all of them.

`publicPath` is the directory **libav's two wasm files** are served from, and both have to be there:

| file | from | when it is used |
| --- | --- | --- |
| `libav.wasm` | `libav-wasm/build/` | browsers without JSPI: Safari, and every browser on iOS |
| `libav-jspi.wasm` | `libav-wasm/build/` | Chrome and Edge 137+, Firefox 153+ |

libav-wasm picks between them at runtime on `typeof WebAssembly.Suspending === 'function'`, so serving
only one does not fail everywhere: it fails on exactly the browsers that pick the missing file, which
reads as a browser bug rather than a missing asset. Serve both.

`libavWorkerUrl` (`libav-wasm/build/worker.js`) is named individually and still copies fine.

Take all three from the libav-wasm this package depends on. An older worker writes another timeline and reports no
`timestampOffset`, so playback fails at load. Copied under fixed names, they also change under a page that is open while
you deploy a new version, which then can no longer play. Imported as urls, they carry a hash like the rest of your build.
libav-wasm appends the file's name to `publicPath`, so pass the url of the one the browser takes with a `#` behind it:

```ts
import libavWorkerUrl from 'libav-wasm/build/worker.js?no-inline&url'
import libavWasmUrl from 'libav-wasm/build/libav.wasm?no-inline&url'
import libavJspiWasmUrl from 'libav-wasm/build/libav-jspi.wasm?no-inline&url'

const publicPath = (typeof WebAssembly.Suspending === 'function' ? libavJspiWasmUrl : libavWasmUrl) + '#'
```

`cjkFontUrl` is this package's own `noto-sans-jp.otf` (`import cjkFontUrl from
'@banou/media-player/noto-sans-jp.otf?no-inline&url'`), Noto Sans JP cut to the JIS X 0208 kanji. jassub's libass has no
system font fallback, so without it Japanese in a style whose font has no Japanese, which is how releases set song
lyrics, draws as empty boxes. It is fetched only once the selected track shows CJK text, after `defaultFontUrl`,
and draws only the glyphs that face lacks.

The two fonts have Latin, Greek, Cyrillic, Hebrew and Japanese letters. An SRT or WebVTT file, or a text track of the
media, with any other letter (Korean, Chinese, Arabic, Thai, Hindi) or an emoji is shown as page text, which has the
system's fonts. An ASS track stays with jassub and the fonts that the media brings. Those can be many MB, so they load beside
the film, and until they are there its lines are in the player's own font. A file beside the media brings none,
so it is page text too when most of its lines have such letters, as is a track of a media without fonts.

`normalizerWorkletUrl` is this package's own `dist/volume-normalizer-worklet.js`, one plain module with no imports
that copies fine or imports as a url; see [the volume normalizer](#the-volume-normalizer).

### Third-party licences

Open **Settings > Licences** in the app. The build collects the licences and
source references for the player and its workers in
[licenses/all.txt](https://player.fkn.app/licenses/all.txt). The npm archive
contains the same notices under `app/licenses/all.txt`. The list includes
FFmpeg 7.1 with the [decoder's patches and build instructions](https://github.com/banou26/libav-wasm/tree/v0.8.22)
and [FFmpeg 9.1 for Cadence](decoder/README.md).

The library bundles the JavaScript interface to JASSUB without its global frame
callback shim. The app drives subtitles from media events on browsers without
frame callbacks. JASSUB's worker and binary assets remain separate files. Keep
the asset imports below when integrating the player.

### JASSUB worker and assets

jassub 2's worker is an ES module that imports `abslink` and `lfa-ponyfill` by bare specifier plus
five relative siblings, and it spawns a nested worker of its own. Copying one file out of
`node_modules` produces something no browser can load, so the bundler has to build that graph. With
vite that is one query each, in your own source:

```ts
import jassubWorkerUrl from 'jassub/dist/worker/worker.js?worker&url'
import jassubWasmUrl from 'jassub/dist/wasm/jassub-worker-modern.wasm?no-inline&url'
import jassubWasmWorkerUrl from 'jassub/dist/wasm/jassub-worker-modern.js?no-inline&url'
import jassubLegacyWasmUrl from 'jassub/dist/wasm/jassub-worker.wasm?no-inline&url'
import jassubLegacyWasmWorkerUrl from 'jassub/dist/wasm/jassub-worker.js?no-inline&url'
import defaultFontUrl from 'jassub/dist/default.woff2?no-inline&url'
```

`?no-inline` is load bearing for anything built with `build.lib` set: vite inlines every asset as a
base64 data url in library mode and ignores `assetsInlineLimit` while doing it, so without it the two
wasm builds, their scripts and the font land in your entry chunk as about 6 MB of base64.
`src/asset-urls.ts` in this repo is the same six lines and is meant to be copied. With them, one pass
is enough even in library mode: from jassub 2.5.35 the worker loads its wasm script by url instead of
bundling it, so the worker chunk comes out at 90,949 bytes with no base64 in it, with `build.lib` set or not.

`?no-inline&url` needs a type declaration, because vite's own ambient `*?url` only matches a specifier
ENDING in `?url`. See `src/vite-env.d.ts`.

The two wasm builds are picked at runtime:

| option | file | when it is used |
| --- | --- | --- |
| `jassubWasmUrl` | `jassub/dist/wasm/jassub-worker-modern.wasm` | wherever RELAXED SIMD exists and the device reports more than 2 GB of memory |
| `jassubLegacyWasmUrl` | `jassub/dist/wasm/jassub-worker.wasm` | everywhere else |

Each build runs from its own script, `jassubWasmWorkerUrl` and `jassubLegacyWasmWorkerUrl`, which jassub's worker
imports and starts its threads from, so they are served from your origin as JavaScript and come from the same jassub
version as the wasm beside them.

The test is RELAXED simd, not baseline simd: jassub validates a module using `i8x16.relaxed_swizzle`.
That is a much later feature than plain SIMD, so the second file is not a museum piece for ancient
Safari the way it was under jassub 1. The memory rule is jassub's own (`navigator.deviceMemory`): its SIMD
build allocates with mimalloc, which grows the heap two to three times as far. Serve both.

Serve the wasm as `application/wasm`: jassub instantiates it with `instantiateStreaming`, which
refuses any other content type.

No cross-origin isolation is needed. jassub allocates a shared `WebAssembly.Memory` unconditionally,
which constructs on a plain origin in both engines (measured on Chrome 152 and Firefox 154), and its
own thread count is gated on `crossOriginIsolated`, so without COOP and COEP it simply runs single
threaded.

The chrome brings its own scale and needs nothing from the host page's root font. Everything is sized
against `--mp-unit`, which defaults to `10px` on the player element; set it there to rescale the whole
chrome at once.

### Ambient mode

The player uses the [ambient renderer](#ambient-lighting-for-other-players) for both native and software-decoded video. It supplies its CSS scale and the current decoded canvas automatically.

An "Ambient mode" switch is shown in Settings by default (starting off until toggled) whenever the player
has a readable `<video>` element. Pass `ambientMode` (or an options object) to turn it on by default or
customize it, `ambientMode={false}` to start off explicitly, or `ambientMode={null}` to hide the setting:

```tsx
<MediaPlayer
  {...source}
  ambientMode={{ area: 'around', fillMode: 'edge', spread: 100 }}
  onAmbientModeChange={(enabled) => saveAmbient(enabled)}
/>
```

`area` accepts `'around'` (default), `'sides'`, `'top-bottom'`, or `'full-page'`; `fillMode` accepts
`'edge'` (default), `'stretch'`, `'average'`, or `'vivid'`; `spread` clamps to `25..200` (default `100`);
`glow` and `bars` toggle either layer independently. Ambient lighting pauses in fullscreen, in Document
Picture-in-Picture, and when `prefers-reduced-motion: reduce` is set.

The outer halo layers at `z-index: -1` so sibling page text and controls stay on top. Any ancestor
container between `<body>` and `<MediaPlayer>` that sets an opaque `background` should also set
`isolation: isolate` so the glow paints above that background rather than behind it.

### Ambient lighting for other players

Use `@banou/media-player/ambient` with your own `<video>`. This entry loads no React, CSS, media engine or worker. Importing it starts no work. The full player already uses this renderer internally.

```ts
import {
  AMBIENT_SAMPLE_HEIGHT,
  AMBIENT_SAMPLE_WIDTH,
  createAmbientRenderer,
  supportsCanvasFilter,
} from '@banou/media-player/ambient'

const renderer = createAmbientRenderer()

// Call when enabled and motion is allowed. Keep the canvas behind the video.
function attachGlow(video: HTMLVideoElement, canvas: HTMLCanvasElement) {
  const layout = renderer.computeAmbientGlowVars('around', 100, 'edge')
  canvas.width = AMBIENT_SAMPLE_WIDTH
  canvas.height = AMBIENT_SAMPLE_HEIGHT
  canvas.style.filter = supportsCanvasFilter() ? 'none' : layout.filter
  return renderer.subscribeAmbientVideo(video, canvas, 'glow', 'edge', layout.filterSpec)
}

const stop = attachGlow(video, canvas)
// When disabled, replacing the video, or unmounting
stop()
```

Set the canvas CSS size separately from its backing dimensions. Clip the wrapper to the returned insets and mask, and extend the canvas by `layout.bleed` on every edge. Use the same renderer with `'bars'` and `AMBIENT_BARS_FILTER_DEFAULT` to fill letterboxing. Layers on one video share a sampler. The last unsubscribe releases listeners and frame callbacks.

Pass `{ unit: '--player-unit' }` to use a pixel-valued CSS property instead of rem. For software video, pass `canvasSource: { get: video => surfaces.get(video), frameEvent: 'frame' }` in the renderer options and dispatch the event on the video after drawing. The video remains the clock. For a video your page turns or mirrors with a CSS transform, pass `orientation: { get: video => ({ turn: 90, mirror: false }), changeEvent: 'turned' }` and dispatch the event on the video after each change.

### Ambient lighting for still images

Pass an already loaded image and its background canvas to `drawAmbientImage`. Call once on load,
and again if lighting is enabled after the image loaded. No subscription or cleanup is needed.

```ts
import { createAmbientRenderer, drawAmbientImage } from '@banou/media-player/ambient'

const renderer = createAmbientRenderer()
const filter = renderer.formatAmbientFilter({ blurUnits: 4.8, saturate: 1.2, brightness: 0.3 })

function paintPage(image: HTMLImageElement, canvas: HTMLCanvasElement) {
  canvas.hidden = !drawAmbientImage(image, canvas)
}
```

By default the sample fits inside 160 by 1024 pixels, preserving proportions without enlarging small
images. Pass `{ maxWidth, maxHeight }` as the third argument to change either limit. Animated files
supply one static frame. The renderer makes no second request and never reads the pixels, so a
cross-origin image can light the margins even if the browser forbids reading its canvas.

For a scrolling strip, size each canvas to its page with CSS. Stretch the background horizontally,
clip it at the page cut, then apply the CSS `filter` above to the whole strip so neighbouring pages
blend without a seam. Keep the canvas behind the original picture and out of the accessibility tree.

## What it does

Play and pause, seek with a preview thumbnail and a keyframe-accurate scrub, chapters on the seekbar,
an offer to skip an opening or ending, volume on a log curve, mute, playback speed, audio track
selection, subtitle track selection, a picture that turns, mirrors and fills the player, picture in
picture, fullscreen, and keyboard shortcuts. The component
persists nothing: it tells the app [what the viewer chose](#settings-the-app-keeps), and starts from what the app
passes back.

The shortcuts (Space or `k`, `f`, `m`, the arrow keys, and `<` and `>` to pause and step one frame back or forward)
listen on the whole page, and leave Ctrl, Cmd and Alt combinations to the browser. `?` lists the ones that do something
on the current media, as the settings menu's "Keyboard shortcuts" does. The frame steps need a media
with `requestVideoFrameCallback`, which a `media` playing in another document does not have; its host can pass
`stepFrame` to make the step inside that document instead. Pass `shortcuts="player"`
for a player among other content: a key then acts only from inside the player (a click on the picture puts the focus
there) or while it is fullscreen, and Space and the arrows keep scrolling the page everywhere else.

### Chapters

Chapters come from the container, and the seekbar draws them as segments with a break at each
boundary. Hovering one lifts it above its neighbours and names it beside the time in the preview.

Pass `chapters` to supply them yourself, on either arm, and they win over whatever the file declared:

```tsx
<MediaPlayer {...source} chapters={[{ start: 0, end: 88, title: 'Opening' }]} />
```

They are `{ start, end, title }` in seconds, ordered and non-overlapping, and they need not cover the
whole duration. A local file gets them from libav automatically, so this is for a source that knows
chapters the container does not.

Settings lists them under **Chapters**, and a press on one goes there. One with no title reads `Chapter 3`.

### Saved moments

```tsx
<MediaPlayer {...source} bookmarks={saved} onBookmarksChange={save} />
```

With `onBookmarksChange` the viewer can save the moment that plays, and rename and remove the ones they saved, among the
chapters in Settings. The player keeps none of them: each change hands over the whole new list, `{ time, title? }` in
seconds and sorted by time, to keep with the media and pass back in `bookmarks`. Without it, those passed are listed and
marked on the seekbar all the same.

A click near a mark lands exactly on its moment. One past the end of the file has no mark and cannot be gone to, but
stays in the list. A live stream has none.

### Late or early subtitles

The settings in the subtitles menu move the timing in steps, or by ear: **Which line do you hear?** lists the lines
around the playhead, and pressing the one being spoken makes it start now. The timing belongs to
the track it was set for, and the tracks of the file itself have one between them, since they share its clock.
`subtitleCues()` on the player's state is the text of the track that is on, for a chrome you draw yourself.

### Rotate, mirror and fill

The Picture page of the settings menu turns the picture a quarter clockwise at a time, mirrors it, or makes it fill the
player. It is there for a local file and for a `media` that is a `<video>` of this page, not of a frame in it. What the
viewer chose lasts until the player is given another file or another `media`, and `onSettingsChange` does not report it.
Subtitles and controls stay as they are, while the ambient light, the seek previews and picture in picture follow the
picture. An app reaches the same choices through `usePlayer((state) => state.picture)`.

It is a CSS `transform` on the `<video>`, set only while something is chosen, or where the player itself has to turn a
film that a phone took upright.

### Skip Opening and Skip Ending

When a chapter looks like an opening or an ending, a button offers to jump past it, appearing a
second before the chapter and staying six seconds. It never skips on its own, so a wrong guess costs
a button nobody presses rather than a jump out of the episode.

The guess is made from the chapter title, against the names releases actually use (`OP`, `Opening`,
`ED`, `Ending`, `Credits`, and the same names carrying a song), and it defers across the whole file:
`Intro` is the opening where nothing else claims to be, and the cold open where an `OP` follows it.
A file whose chapters carry no usable name at all falls back to shape, where a chapter of about
ninety seconds in each half of the runtime is the opening and the ending. Nothing shorter than
fifteen seconds is ever offered, and a disc that is mostly themes offers nothing, because there the
themes are what is being watched.

The same guess is published on its own, for a page that has to know what a chapter is without loading the player:
`classifyChapters(chapters, duration)` from `@banou/media-player/chapters`, which imports nothing else of the player,
gives `'opening'`, `'ending'` or undefined for each chapter. `duration` is the length of the film in seconds, for
chapters that do not cover it.

### Picture in picture keeps the subtitles

On a top level page of a browser with Document Picture-in-Picture (Chromium on a desktop), the whole
player moves into such a window: the controls, the menus, the keyboard shortcuts and the subtitles
work there as in the page, and nothing is composited. The page keeps a button that brings the player
back. Fullscreen is not offered in the window. The page's stylesheets are copied into it, so the
app's own overlay keeps its styles, except for a rule that reaches it through the page's own
ancestors of the player.

Safari takes the film's own video into its window. The subtitles go along as text there, with their
italics, bold and underline, and the window closes once the film changes.

Everywhere else (a player in a frame, where that window cannot open, Chrome on Android, Firefox, and in
Safari a film that the player decodes itself or turns) the subtitles are composited into the picture, as
follows.

Subtitles are painted by jassub onto a canvas over the video, and picture in picture takes a video
element and nothing else, so the browser has no way to composite the two: a plain
`requestPictureInPicture()` puts the bare video in the window and leaves the subtitles on the page.

That canvas belongs to jassub from version 2 on: the constructor transfers it to a worker, which an
element accepts exactly once, and `destroy()` removes it from the document. So the player renders a
subtitle LAYER and the engine mounts one canvas inside it per pipeline build. Anything reaching for
the surface has to look it up through the layer each time rather than hold it.

So the player composites them itself. Every presented frame is drawn to an offscreen canvas with the
subtitle canvas, or the lines of page text, on top, and `captureStream()` turns that into a
MediaStream backing a hidden video element, which is the one that enters the window. On a phone a
`MediaStreamTrackGenerator` does, and gets no frame before it has taken the last one. The original
element keeps playing and stays the only audio source, since neither stream carries an audio track.

The mirror element is never paused. A paused video stops rendering its MediaStream, so pausing it to
reflect the real element froze the window: seeking while paused left the old scene on screen. The
transport state is carried by the Media Session instead, which is what the window reads for its
play/pause button.

Frames are painted on the page's frame callbacks, which follow the browser window, not the picture
in picture one: they stop with the browser window minimized or off screen, while the window is still
on screen. A timer then paints each new picture instead, up to 60 a second, or 30 on a phone. The
page's own video is hidden while the window is open, as Chrome's own picture in picture does, because
a video shown in the page moves its picture only on the page's rendering, so every paint would read
the same frame for 250 ms. Styled subtitles are rendered on the page's rendering too, so while the
page is hidden the window shows their lines as plain text, and once they fall two seconds behind the
video they are left out rather than shown wrong. `scripts/measure-picture-in-picture.mjs` measures
each state.

The window outlives the player. A player unmounted while its window is open leaves it open for a
second, and the next player mounted in the same document in that time plays in it, at the shape of
its own video. So an app that mounts a new player for the next episode keeps the window without a
click, which a new window would need. If no player takes the window in that second, it closes.

Where that path is unavailable the player offers no picture in picture control.

### Picture in picture for a media you do not own

In Safari a `media` that is a `<video>` of the page has the control as well, since the window takes the
video itself. Elsewhere, and for a video in a frame, it has none unless the host opts in: a browser opens
picture in picture only for a click in the document that owns the `<video>`, so the host has to take
that click:

```tsx
// `.frame` sets `pointer-events: none`, so clicks reach the chrome everywhere else
<MediaPlayer
  media={media}
  pictureInPicture={{ onArmedChange: (armed) => { frame.current!.style.pointerEvents = armed ? 'auto' : '' } }}
>
  <iframe ref={frame} className='frame' />
</MediaPlayer>
```

While the pointer is over the control, the chrome lets a click through at the control's box and the
host is told it is armed, so its frame takes that click and enters picture in picture from inside.
The control follows the media's `enterpictureinpicture` and `leavepictureinpicture` events, and in
picture in picture a click on it calls the media's `exitPictureInPicture`.

A finger never rests on the control before it presses, so a tap cannot arm it. The control is offered
only where the primary pointer hovers (`(hover: hover) and (pointer: fine)`), and a touch hides it
until a pointer that hovers moves again.

### Cadence

On [player.fkn.app](https://player.fkn.app/), enable **Cadence** under Settings.
The arrow beside the switch opens the interpolation controls.
The switch starts off. The player remembers your changes on this site.
Hosts that supply FlyHigh assets also offer an **Anime** switch to choose between profiles.

* **Anime on** selects Cadence. It checks camera motion locally with WebGPU for 1080p
  SDR H.264 or HEVC at 23.976 or 24 fps. Auto holds flagged frames. Strict leaves
  the entire shot original on a warning. Keep can show visible artifacts. Original
  keeps measuring while showing the source.
* **Frame rate** sets the target for interpolated pictures to 30, 36, 40, 48, 60
  or 120 fps. The default is 60. Lower values give gentler smoothing. Changing
  this setting leaves playback speed and sound alone. A new rate can take effect
  on the next scene. When a scene uses a different rate, the status shows
  that rate. The playback buffer estimate uses the selected rate.
* **Motion blur** starts **Off**. Choose **Light** for a subtle blur or
  **Sphinx 30 ms** for a softer, centre-weighted blur along the camera movement.
  Rate and blur are remembered independently of the interpolation mode.
* **Custom** selects Hold frame, Skip shot or Keep independently for each of six
  checks. Set both error fields to 3 to allow up to 3% unsupported pixels in one
  frame and on average in a shot. A frame limit replaces the local patch check.
  Independent motion is a separate percentage. Increase it before loading a file
  or seek back before the shot to scan again. Other checks still apply.
  **Edge depth** sets how far a picture defect must reach in from the edge to
  count. Clear the field to use 16 pixels, the Auto default. Strict uses 8.
* **Anime off** selects [FlyHigh Engine](https://github.com/getflyhigh/flyhigh-engine)
  when a host supplies its licensed assets. It targets 60 fps, skips streams already
  at that rate and limits the working picture to the pixel count of 1080p.
* **Use automatic** restores the current title's hint in hosts with both profiles.
  Without `flyHigh` the hook offers only Cadence. The standalone app and embedded
  widget keep the original picture for titles marked as non-anime, including
  standalone links with `?anime=0`.

Native playback keeps the clock, sound and captions. Disabling the layer releases
the renderer without reloading the video. After a graphics failure, Cadence waits
10 seconds and retries on newly arriving video. Each further failure doubles the
wait until a new playback run starts. Already buffered video plays at its original
frame rate. Protected, remote and software-decoded sources should use the original
picture.

The opt-in React hook is available separately from the main player entry.
Keep the assets on the player’s origin. Pass the current title's optional boolean
hint on every render. The viewer's override wins until reset. An app that
[keeps the settings](#settings-the-app-keeps) passes `{ settings, onSettingsChange }`
after the hint, and the profile is kept with them.

```tsx
import MediaPlayer from '@banou/media-player'
import { useCadence } from '@banou/media-player/cadence'
import workerUrl from '@banou/media-player/cadence-worker.js?no-inline&url'
import decoderUrl from '@banou/media-player/cadence-video.wasm?no-inline&url'

const flyHigh = {
  wasmUrl: '/flyhigh/flyhigh_web_bg.wasm',
  graphUrl: '/flyhigh/graph.json',
  manifestUrl: '/flyhigh/flyhighfg.json',
  weightsUrl: '/flyhigh/flyhighfg.bin',
}

function Watch({ anime, ...props }) {
  const layer = useCadence({ workerUrl, decoderUrl, flyHigh }, anime)
  return <MediaPlayer {...props} videoLayer={layer} />
}
```

FlyHigh Engine 0.22.0 is Apache-2.0. The [FlyHighFG weights](vendor/flyhigh/README.md)
are separately licensed CC BY-NC 4.0. Commercial products require a separate
license. The public site and npm archive omit the model weights. Supply your
licensed assets from the [web release](https://github.com/getflyhigh/flyhigh-engine/releases/tag/v0.22.0)
to enable the second profile in your app.

A host can supply a switchable layer as `videoLayer={{ label, preference, available, mount }}`.
Use a stable factory for `mount` and a separate local storage key for `preference`.
See [the app integration](src/cadence.ts). A switchable layer can replay up to 32 MiB
or 128 compressed fragments from the current run when enabled. Only the enabled layer
starts a worker. When the player has already buffered more, a seek can supply a fresh run.
On a backward seek, Cadence can reuse a buffered ending of up to 1440 pictures
(about a minute at 24 fps) and 16 MiB of compressed video. If the ending exceeds
either limit or starts with a group that needs earlier pictures, playback can
continue at the original frame rate through that stretch.

The optional [decoder](decoder/README.md) supplies the original video planes for analysis.
Update the worker and decoder together. If you copy them to your own server,
give changed files new URLs so the browser loads both from the same build.
When analysis falls behind, Cadence leaves that stretch of video at its original
frame rate and resumes smoothing further ahead. The timeline shows the whole
interval as original. Playback continues without skipping any of the film.
If this happens on an HEVC file, the Cadence menu explains why the processor
does extra work and suggests trying an H.264 version.

### Anime4K

On a screen larger than the file, the settings menu offers **Anime4K**: line art restored and doubled in size on the
graphics card, drawn over the picture and under the subtitles. It is off until the viewer turns it on, and only one
enhancement is on at a time, so it gives way to Cadence and the other way round. There is nothing to pass or to serve.

It needs WebGPU on a real graphics card, in a browser that hands the card a video (Firefox 161 does not). The row is not
shown otherwise, nor for a media the player does not own, a picture the player decodes itself, or HDR. While the picture
is not enlarged by a fifth or more it rests, and so it does for a film of 48 pictures a second or more, which it would
make less smooth. A card that takes more than 60 % of a frame's time gets a lighter version, and the plain video when
that is too slow as well.

The shaders are upstream's "Mode A (Fast)" by [bloc97](https://github.com/bloc97/Anime4K), MIT licensed
(`src/lib/anime4k/LICENSE`). `node scripts/anime4k.mjs vendor/anime4k src/lib/anime4k/networks.ts` converts the original files in
`vendor/anime4k`, and a test compares the result with pictures the originals drew in mpv.

### A video layer for local playback

A local player can hand its fragmented MP4 output to a canvas renderer. Use a stable `videoLayer` function
so the same renderer survives updates to the player's props.

```tsx
import type { VideoLayer } from '@banou/media-player'

const layer: VideoLayer = ({ video, canvas }) => createRenderer({ video, canvas })

<MediaPlayer {...source} {...playerAssets} videoLayer={layer} />
```

The renderer returns `onOutput` and `destroy`. Its canvas starts hidden above the video, under the controls
and subtitles. Set `canvas.hidden = false` when a replacement picture is ready and hide it again on gaps
or errors. Leave playback and timing with `video`. A renderer that throws is disconnected and hidden.
One that prepares its pictures ahead of time can also return `loadAhead`, how many seconds of the film it needs
ahead of the playhead. The player loads 30 by itself, or what its own `loadAhead` prop says, and of more than 30 at most 100 MB.

`onOutput` receives the same `init`, `run`, `fragment` and `end` messages as `startPlayback` in the engine.
When known, `init.videoCodec` names the input video format, for example `hevc` or `h264`.
Copy any bytes you keep or transfer. Playback owns the buffers. A layer attached partway through a run
receives the current init and run, then new fragments as they arrive. No past video is fetched for it.
Remove the prop to close the renderer. Remote media has no such byte stream.

The layer receives video only on the native MediaSource path. When the player switches to
software decoding, it closes the layer and presents its own canvas. The audio stream stays
with the player and its normalizer.

### Fullscreen kept by the host page

A page that fullscreens an element of its own around the player, so that fullscreen outlasts the player in it, passes
`fullscreen`:

```tsx
<div ref={stage}>
  <MediaPlayer
    {...source}
    fullscreen={{
      active: stageIsFullscreen,
      request: () => document.fullscreenElement ? document.exitFullscreen() : stage.current!.requestFullscreen(),
    }}
  />
</div>
```

The player then calls no `requestFullscreen`. The button, `f` and a double click each call `request` once, during the
press's own event, so the page's `requestFullscreen` has the press's activation, and the button and
`shortcuts="player"` follow `active`, which the page keeps up to date from its `fullscreenchange`. Without the prop
the player fullscreens itself. An iPhone fullscreens nothing but the video element, so the subtitles go along as text
there, with their italics, bold and underline, as they do in the small window that Chrome on Android makes of a player in
full screen once another app opens. Where nothing can go fullscreen, as with music on an iPhone, the button is
left out. A player in another document hands its fullscreen over through [`<MediaPlayer expose>`](#layout), to a mirror
that asks for it.

### The volume normalizer

A "Normalize volume" switch in the settings menu keeps the file's own normal level and turns down what goes well over
it, so a sudden blast comes out near the dialogue and the dialogue is left as it was. It is offered once you pass the
worklet's url, and it is on unless the viewer turns it off or you pass `normalizeVolume={false}`:

```tsx
import normalizerWorkletUrl from '@banou/media-player/volume-normalizer-worklet.js?no-inline&url'

<MediaPlayer
  {...source}
  normalizerWorkletUrl={normalizerWorkletUrl}
  normalizeVolume={saved ?? true}
  onNormalizeVolumeChange={save}
/>
```

The player saves nothing, so an app that wants the choice to stick saves what `onNormalizeVolumeChange` reports and
passes it back.

It works in two stages. A worker reads the file a second time, through `thumbnailRead` when you pass one and only
within `downloadedRanges` (it reads nothing and takes the audio playback fetched, about 30 s ahead of the playhead, for a
source that `readsDownload`, while the film still fills its buffer from a slow one, and from then on if that is less than
three times as fast as the film plays), decodes its audio with WebCodecs, learns the file's normal level (the median 400 ms
loudness) and computes a cut with unlimited lookahead, so a cut starts before a spike: every 10 ms of the output is
held to 10 LU over the normal level and every 50 ms to 8 LU. It analyses what is near the playhead first and then the
rest of the file, keeping only 1 ms loudness readings, never the audio. Wherever that analysis has not reached the
playhead, and for a track this browser's WebCodecs cannot decode, an AudioWorklet plays a live stage: a 100 ms detector
that cuts what goes 5 LU over the level heard so far, and the 10 ms loudness held to 10 LU over it, seen 10 ms ahead.
Neither stage ever boosts. Once routed, on or off, the sound plays 10 ms behind the picture and in stereo, on any
speakers: surround sound is mixed down.

The url names one file that is both the worklet and the worker's script, so it has to be a script your origin serves:
a page whose CSP says `script-src 'self'` refuses a worklet or a worker from a `blob:` or `data:` url, and
`build.lib` inlines assets as `data:` without `?no-inline`. A worker must also be same-origin, so serve it from the
page's own origin.

The first time it is on, the `<video>` is routed through Web Audio for the rest of its life, because an element cannot
be handed back; off is a bypass. Routing waits until the AudioContext runs: one that autoplay rules hold back resumes
on the page's next click, tap or key press, and the video plays as it always did until then. WebKit is refused
(`createMediaElementSource` in `@banou/ponyfill/web-audio`), since a routed element loses its volume and mute there.
The refusal comes when routing would, once the switch is on and the AudioContext runs: until then the switch reads as
available, and from then on it reads Unavailable, with the element never routed and playing as it always did.

### Sound presets

The settings menu's "Sound" page has clearer voices, less bass and softer highs, each heard as soon as it is chosen. It
needs the same `normalizerWorkletUrl` and no other option, and works with the normalizer off. A preset only turns a part
of the sound down, after the normalizer, and like it routes the `<video>` through Web Audio the first time, so the page is
not there in WebKit. The choice is [a setting the app keeps](#settings-the-app-keeps), `soundPreset`.

### Sound output

The settings menu's "Sound output" page lists the viewer's other speakers and headphones by name, wherever the browser
can move the sound that plays now: not on phones and tablets, and not in Firefox once the normalizer or a preset has
routed the `<video>`. Browsers name no device before the viewer allows the microphone, so pressing the row may ask for
it, and the player lets go of it once it has the names. A player opened after the viewer has blocked it has no such row,
unless a device is chosen already. Firefox asks with a list of its own instead. The choice is for every player of the
page, lasts until the page closes and is never stored or reported. When the device goes away, the sound comes back on
the system's default.

A page that shows the player in an iframe has to allow both from the start, or the row is not there:

```html
<iframe src="https://example.com/player" allow="autoplay; fullscreen; microphone; speaker-selection"></iframe>
```

### Autoplay next episode

An app that plays the next episode itself passes `autoplayNext` to show an "Autoplay next episode" switch as the first
row of the settings menu. The player plays nothing next and saves nothing: save what `onAutoplayNextChange` reports
and pass it back, as for the volume normalizer. Without the prop there is no switch, unless a page framing the player
sets one through [`<MediaPlayer expose>`](#layout).

### Sleep timer

```tsx
const [sleepTimer, setSleepTimer] = useState<SleepTimer | null>(null)

<MediaPlayer key={episode.id} {...source} sleepTimer={sleepTimer} onSleepTimerChange={setSleepTimer} />
```

An app that keeps the timer from one episode to the next passes `sleepTimer`, null while it is off, to offer a "Sleep
timer" in the settings menu. It is a wall clock time in ms: the player pauses once it has come, and reports null. A player
given a time that has passed does not start its file, so an episode that was loading meanwhile stays paused. A `media` is
started by the app, which looks at the time itself.

A time that passes while no player is open is reported by none. Drop it when the viewer opens an episode, which would
not start otherwise.

Beside `autoplayNext` there is "End of this episode", which is `'episode'`. The media then ends as ever: play nothing next
when `ended` finds that value. It is reported null once the ended media plays again or goes away.

### Details

The last row of the settings menu opens a page with the size of the picture, its frame rate and format, the sound of the
track playing, and whether the graphics card or the processor decodes the picture. Each is there only when it is known,
and none of it is read from the source again. A `media` of your own shows the size of its picture, when it reports one.
Sound that libav has to convert for the browser is left out.

`usePlayer((state) => state.details)` gives an app the same facts, as `MediaDetails`, or null while nothing is known.

### Settings the app keeps

```tsx
<MediaPlayer
  {...source}
  normalizeVolume={false}
  settings={saved}
  onSettingsChange={(change) => save({ ...saved, ...change })}
/>
```

`onSettingsChange` reports what the viewer changed in the player's own menus and controls, and only that: volume and
mute, the volume normalizer, the sound preset, ambient mode, autoplay, languages, Cadence or Anime4K, and the size,
background and position of plain subtitles. `PlayerSettings` is plain data, so save it as it is and pass it back in
`settings`. A name that is absent was never touched, and there the player's other options (`normalizeVolume` above) are
what the app asks for. A name that is present wins over them. The timing of the subtitles is not part of it, since it
belongs to one file, nor is a track the app selects itself through `externalSubtitleSelection`, which is no choice of the
viewer's.

The volume is set as each media starts, and languages are read then. Everything else follows `settings` at once.

### In another FKN app

`@banou/media-player/embed` shows the viewer's own player: the one FKN runs for `npm:@banou/media-player`, in a frame of
its own, with the settings from their FKN account. Those win over what the app asks for.

```tsx
import { mount } from '@fkn/lib/packages'
import { EmbeddedPlayer } from '@banou/media-player/embed'

<EmbeddedPlayer
  mount={mount}
  video={file.id}
  read={read}
  size={file.size}
  readsDownload
  title={file.name}
  autoplay
  fallback={<OwnPlayer />}
/>
```

It fills its parent and takes the options of `MediaPlayer` that can cross to another page: the source and what is known
about it, `bookmarks`, `episodeNavigation`, `sourceSwitch`, `externalSubtitles`, `sleepTimer`, `fullscreen` and the
callbacks. `read` runs in the app's page, so a source only the app can open stays there. Pass `blob` in its place when the
app has the whole file, `thumbnails` as pictures (`{ blob, startTime, endTime }`), and `startAt` to resume. `overlay` and
`children` cannot cross: draw over the player's parent instead, and hide it along with the controls by the
`controlsVisible` of what `onPlayer` hands over.

- Keep it mounted. Another `video` opens in the same player, which keeps its full screen. Opening the player takes a
  moment, and FKN tells the viewer each time.
- `fallback` is shown when it does not open within twelve seconds: offline, refused, or an FKN too old for it.
- The app hears of the viewer's autoplay choice, through `onAutoplayNextChange`, and of no other.
- `onPlayer` hands over a [media to read and drive](#layout), with `play()`, `currentTime` and the events of an element.
- The player keeps a [sleep timer](#sleep-timer) of its own from one `video` to the next when the app passes none. An app
  that plays the next one looks at the `sleepTimer` of that media on `ended`, and plays nothing on `'episode'`.
- A key the player has no use for is dispatched on its frame, so Escape still reaches the page around it, and closes the
  modal dialog it is in. The player's own shortcuts work once its frame has the focus.
- The page's `frame-src` has to allow `https://*.sdbx.app`. The app needs `@fkn/lib` 0.9.100 or later.

### Preferred languages

Pass the languages to start a file in, and save what the viewer picks:

```tsx
<MediaPlayer
  {...source}
  preferredAudioLanguage={saved.audio}
  preferredSubtitleLanguage={saved.subtitles}
  onPreferredAudioLanguageChange={(audio) => save({ ...saved, audio })}
  onPreferredSubtitleLanguageChange={(subtitles) => save({ ...saved, subtitles })}
/>
```

A preference is a tag or a name (`ja`, `ja-JP`, `jpn`, `Japanese`, `English (US)`), and a pick is reported the way the
track names its language, its tag or else its title, or null for subtitles off. A file starts on its full audio track in
the preferred language, else on its default: a commentary or an audio description in it does not count. Subtitles start
on the full track in the language, else on a signs and songs one in it, else on the default. A track is a commentary, a
description or forced subtitles when its title says so or the file marks it as that, unless the title calls it full. The
default is the track that the file marks as its default, else its first, and of the subtitles a full one if there is
any. What the viewer picks wins for that file. A subtitle track that names no language is reported by its title, and
only when it turns subtitles on, so the next file starts with them on: on the track of that title if it has one, else on
its default, else on an external track that names no language either, unless there are several of different names.

To start in the viewer's own language, pass it as both preferences with `alwaysShowSubtitles={false}`: a file with audio
in it plays that audio with subtitles off, and any other plays its original audio with subtitles in it. Subtitles are
left off only where the audio plays in their language, so a picked audio language other than theirs keeps them on. The
original is the file's track in `originalLanguage` when the source knows it (`ja` for anime), else the file's default:
on a dual audio file whose default is a dub, only `originalLanguage` finds the original.
`onAlwaysShowSubtitlesChange` reports true when the viewer turns on subtitles in the language the audio plays in, for
the app to pass back as `alwaysShowSubtitles`. The rule is `startingTracks(audio, subtitles, preferences)`, from
`@banou/media-player/language`, and `defaultSubtitles(subtitles)` finds the default among a file's subtitles.

A media the player does not own reports picks the same way, by the option's label once the source's `select`
resolves, and its host applies the preferences to its own tracks: `preferredSelection(kind, selections, preferences)`,
from `@banou/media-player/language`, names the option to select by the same rule, the audio selected standing for the
source's default, and imports nothing else of the player. `languageTag(pick)` from the same module gives a pick's BCP 47
tag (`jpn` gives `ja`, `Português (Brasil)` gives `pt-BR`), or undefined for one naming no language, for code that reads
tags.

### Labels in the viewer's language

The controls, tooltips, menus, skip offers and failures are in English. Pass `language`, a BCP 47 tag such as the
host page shows, for another:

```tsx
<MediaPlayer {...source} language="fr" />
```

They are shown in the closest language the player has: Latin American Spanish (`es-419`, for every `es-*`), Brazilian
Portuguese (`pt-BR`, for every `pt-*`), French, German, Italian, Russian, Japanese, Korean, Simplified and Traditional
Chinese (`zh-Hans`, `zh-Hant`), Turkish, Polish, Arabic, Hebrew, Indonesian, Vietnamese, Thai, Hindi, Ukrainian, Dutch,
Swedish, Czech, Greek, Romanian, Hungarian and Malay, else English. The numbers in them are written as the tag writes them
(`es-AR` gives `0,5x`, `es-419` itself `0.5x`), always with the digits 0 to 9, and track languages are named in it, even
when the labels are English (`en-DE` gives `0,5x`). A language's text is fetched the first time a player shows it, with
FormatJS (`@formatjs/intl`), and the labels are English until it has arrived. A player given no `language`, or one it does
not have, fetches neither.
The bar and the seek bar stay left to right in every language: a host page written right to left puts `dir="ltr"` on the
player's parent.

Each language is `src/lib/locales/<tag>.json`, keyed by the English of `src/lib/labels.ts`; a unit test holds every
file to FormatJS's `verify` against that English.

## Layout

One package. The standalone app imports `src/lib` by its published name.

- `src/main.tsx` mounts the site. `src/routes/home.tsx` connects the library, player and queue in
  `src/app/`. The site builds into `build/` with `vite.config.ts`.
- `src/lib/engine/` the pipeline, with no React in it: MediaSource feeding, remux, jassub, thumbnails.
  Published as `@banou/media-player/engine`.
- `src/lib/remote` is the player driven from ANOTHER document, over [osra](https://osra.banou.dev).
  Published as `@banou/media-player/remote`.

  In the document that renders the player, one prop serves it to whoever frames that document,
  and only to them, or to a named origin:

  ```tsx
  <MediaPlayer expose read={read} size={size} publicPath="/" {...workers} />
  <MediaPlayer expose={{ origin: 'https://anime.fkn.app' }} media={media} />
  ```

  A document that serves more than one player gives each an id, and an embedder asks for the one it
  wants:

  ```tsx
  <MediaPlayer expose={{ id: 'left' }} {...left} />
  <MediaPlayer expose={{ id: 'right' }} {...right} />
  ```

  ```ts
  const left = mediaPlayer(iframe, { id: 'left', origin })
  const right = mediaPlayer(iframe, { id: 'right', origin })
  ```

  Both sides default to one unnamed player, so a document with one never says it. Whatever the count,
  it is ONE connection per document in each direction: the ids multiplex over it, serving an id twice
  replaces that player (which is how a source switch is followed), and asking for an id nobody serves
  yet simply waits until somebody does.

  In the embedder, `mediaPlayer` hands back a media of its own, the same `PlayerMedia` shape the
  player drives, so it reads, moves, listens and can even be handed to a second `<MediaPlayer>`:

  ```ts
  import { mediaPlayer } from '@banou/media-player/remote'

  const player = mediaPlayer(iframe, { origin: 'https://torrent.fkn.app' })
  await player.ready
  await player.play()
  player.currentTime = 30
  player.addEventListener('seeked', () => console.log(player.currentTime))
  player.destroy()
  ```

  `play()` settles with the far element's own answer and rejects if the mirror is destroyed while it
  is in flight, the way an element's rejects on an interrupted play, so await it or catch it;
  `pause()` and `load()` swallow theirs.

  Reads are synchronous because the far side is mirrored: every event over there arrives with a
  snapshot, and a write moves the mirror at once before going out to be applied. `play()` settles
  with the far element's own answer, so an autoplay refusal there rejects here. `ready` stays pending
  while nobody answers and rejects on `destroy()` or an aborted `signal`; a `MessagePort` whose peer
  has gone raises no event, so nothing can tell a dead transport from a slow one and the wait has to
  be bounded rather than waited out. Use `signal` for the player's whole lifetime, or
  `Promise.race([player.ready, timeout])` for the wait alone.
  A player that switches sources is followed: the mirror reports `emptied` and then the new state, the way
  an element would. So is a player document that reloads, which is told again what this page had set on the
  mirror: the episode, source and subtitle controls, the subtitles, and `endingOffered`, `autoplayNext` and
  `sleepTimer` as they last were there. Its position, volume and speed are its own, save for a position or
  a volume set while it was loading. Hand a remote player to a second `<MediaPlayer media={player}>` after
  `ready`. A document served with no frame around it serves nobody; `exposePlayer(media)` does the same
  without React.

  A `<MediaPlayer expose>` also carries its chapters, as `player.chapters` with a `chapterschange` event after each
  change (a bare element has none), and hands its fullscreen to a mirror made with `fullscreen: true`: the far
  player's button, `f` and double click then fire one `fullscreenrequest` on the mirror each, within the press's
  activation, and show `player.fullscreen` as this page sets it, until `destroy()` gives the fullscreen back.

  ```ts
  const player = mediaPlayer(iframe, { origin, fullscreen: true })
  player.addEventListener('fullscreenrequest', () => document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen())
  document.addEventListener('fullscreenchange', () => { player.fullscreen = !!document.fullscreenElement })
  player.addEventListener('chapterschange', () => console.log(player.chapters))
  ```

  A page with something of its own in the corner of the far player's skip offer sets `player.endingOffered = false` to
  take the offer of the last ending away. The read is the far player's own word, from after its render, with a
  `chapterschange` event following each change: wait for the false before drawing over that corner, and a player that
  cannot take it (a bare element, an older version) stays true.

  A page that draws something of its own over the player hides it with the controls: `player.controlsVisible` says whether
  they are on the screen, with a `controlsvisiblechange` event after each change.

  A page that plays the next episode itself sets `player.autoplayNext` to a boolean to have the far player show its
  "Autoplay next episode" switch in that state. The far document keeps the value for the player's id while a mirror of
  it is open, so every player it serves under that id shows it, and a viewer's flip there is kept the same way. Reads
  are the far player's own word, with an `autoplaynextchange` event after each change, so a page saves the viewer's
  flip from there; a bare element or an older version reads null.

  `player.sleepTimer` is the far player's [sleep timer](#sleep-timer), set and kept the same way, with a `sleeptimerchange`
  event after each change. It reads undefined while the far player offers none, and null while it is off. A page that
  plays the next episode itself plays none when `ended` finds `'episode'` there.

  Clicking outside an embedded iframe in the parent document automatically dismisses any open control-bar menu in a
  connected remote player (`mediaPlayer(iframe)`). Hosts can also call `player.blurMenus()` on the handle, call
  `usePlayer().blurMenus()` inside the player tree, or pass an incrementing `menuBlurSeq` prop; player window `blur`
  events close open menus automatically too, except on the "Sound output" page, where the browser may be asking the viewer.

  When a media reports `duration: Infinity` and live `seekable` ranges, the seekbar and keyboard arrow shortcuts map
  within the active live window, and the control bar shows a `Live` / `Go live` control plus behind-live offset that
  seeks to a safe live edge.
- `src/lib/embed` is [the viewer's own player inside another FKN app](#in-another-fkn-app). `src/embed.ts` is the page FKN
  opens for it, listed under `fkn.widgets` in `package.json`.
- `src/settings/` keeps the player's settings in this browser and in the FKN account, for the site and the embed.
- `src/lib/react/` the player component, its chrome, and the hooks.
- `src/lib/labels.ts` the chrome's text in English, and `src/lib/locales/` its other languages.

Built by `vite.lib.config.ts` into `dist/`, which is what npm publishes.

## Development

```sh
npm install
npm run dev        # the demo app on port 4560
npm run build      # the app, into build/
npm run build-lib  # the library, into dist/
```

Drop a file onto the app, choose one from disk or open a URL.

On a machine with WebGPU, run `npm run fixtures`, `npm run build` and
`node tests/cadence-player.mjs` to check playback with and without Cadence.
For a visible interpolation check, pass the path to a 24 fps clip with a smooth pan
in the first 45 seconds. Set `PLAYER_ORIGIN` to test a deployed site.
