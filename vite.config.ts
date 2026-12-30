import type { Plugin } from 'vite-plus'

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { zipSync } from 'fflate'
import { defineConfig, lazyPlugins } from 'vite-plus'
import react from '@vitejs/plugin-react'
import { playwright } from 'vite-plus/test/browser-playwright'

import { files } from './package.json'
import { collectLicences } from './scripts/licences'
import { findChrome } from './tests/find-chrome'

// They want a sound card, a graphics card or a machine that does nothing else, and run apart from the rest on GitHub
const cardTests = [
  'tests/lib/react/sound-output.browser.test.tsx', 'tests/lib/audio/volume-normalizer-sync.browser.test.tsx', 'tests/lib/anime4k/layer.test.ts',
]
const noCards = process.env.MEDIA_PLAYER_CARDS === 'none' ? cardTests : []

const firefoxAll = process.env.MEDIA_PLAYER_FIREFOX_ALL === '1'
const chromiumOnlyTests = [
  'tests/park-pointer.browser.test.ts',
  // Firefox OfflineAudioContext.decodeAudioData rejects FLAC-in-MKV, and headless PulseAudio + WebCodecs AAC-in-MKV
  // intermittently stays on the live stage past the 6 s warm-up (Firefox 1538, 2026-11-24).
  'tests/lib/audio/volume-normalizer-sync.browser.test.tsx',
  'tests/lib/engine/subtitle-matrix-at-start.browser.test.ts',
  // stands in for Safari's media source with Chromium's, and Gecko has no `disableRemotePlayback`
  'tests/lib/engine/managed-media-source.browser.test.ts',
  // real fingers and a held mouse come through Chromium's own protocol, in these and in most of the rest
  'tests/lib/react/bookmarks.browser.test.tsx',
  'tests/lib/react/controls-in-use.browser.test.tsx',
  'tests/lib/react/cue-sync.browser.test.tsx',
  'tests/lib/react/double-click-fullscreen.browser.test.tsx',
  'tests/lib/react/host-fullscreen.browser.test.tsx',
  'tests/lib/react/idle-hide.browser.test.tsx',
  'tests/lib/react/pass-through-picture-in-picture.browser.test.tsx',
  // Exercises W3C document.pictureInPictureElement / PictureInPictureWindow; Gecko uses burn-in PiP instead
  'tests/lib/react/picture-in-picture-window.browser.test.tsx',
  'tests/lib/react/skip-chapter-seek-preview.browser.test.tsx',
  // plays each browser itself, on top of an AudioContext that can change output
  'tests/lib/react/sound-output.browser.test.tsx',
  'tests/lib/react/subtitle-matrix.browser.test.tsx',
]

// a function, because vitest writes each project's name onto its instances
const browser = (engine: 'chromium' | 'firefox' | 'webkit' = 'chromium') => ({
  enabled: true,
  // MEDIA_PLAYER_HEADFUL=1 to watch it, and to check whether a layout or a codec decision
  // differs from the headless shell's
  headless: !process.env.MEDIA_PLAYER_HEADFUL,
  // `launchOptions`, not `launch`: a wrong key here is accepted in silence and playwright
  // falls back to its own download, which on NixOS is a path that does not exist.
  //
  // `chromiumSandbox` is pinned ON because playwright defaults it OFF, and `--no-sandbox`
  // makes Chrome offer its VA-API hardware H.264 decoder. On this host that decoder's GPU
  // process crashes after one to four frames, so an MSE stream dies with
  // `PIPELINE_ERROR_DISCONNECTED` and reads exactly like a player bug. Measured 2026-08-10:
  // 4/4 played sandboxed against 0/4 unsandboxed, one variable, plus `exit_code=8704` in
  // Chrome's stderr on every failing run and none of the passing ones. Chromium stops
  // offering hardware decode after 3 GPU crashes PER PROCESS, which is why a reused browser
  // appeared to "warm up" and pass from the fourth run on. No user hits this: a real browser
  // is sandboxed. A test rig that is not will invent bugs that do not exist.
  // `channel` counts where no Chrome is installed: the whole browser, since the headless shell of macOS leaves an open
  // picture in picture window in the shape of the film before (Chromium 151, 2026-12-23).
  // `--mute-audio` is output only: currentTime, buffered and the decode path are identical
  // muted, so it cannot change a result. Without it a suite that plays real media takes
  // over the speakers of whatever machine runs it.
  provider: engine === 'webkit' ? playwright({}) : engine === 'firefox'
    ? playwright({
      launchOptions: {
        executablePath: process.env.MEDIA_PLAYER_FIREFOX,
        firefoxUserPrefs: {
          'media.volume_scale': '0.0',
          // Only the full cross-browser suite needs a sound output.
          'media.cubeb.force_null_context': !firefoxAll,
          // Vitest 5 enables late import maps. Firefox 153 crashes at startup with them on Linux.
          // Let Vitest use its request interception fallback for module mocks.
          'dom.multiple_import_maps.enabled': false,
        },
      },
    })
    : playwright({
      launchOptions: { executablePath: findChrome(), channel: 'chromium', chromiumSandbox: true, args: ['--mute-audio'] },
    }),
  /**
   * The viewport is set explicitly because the default is 414x896, a phone.
   * The chrome branches on `min-width: 768px` and on `pointer: coarse`, so an unset
   * viewport silently tests the mobile layout only, and a container wider than 414 is
   * clipped out of any failure screenshot.
   */
  instances: [{ browser: engine, viewport: { width: 1280, height: 720 } }],
})

/**
 * A year of cache for the files the build hashed, named one by one. Cloudflare answers a path it has no file for with
 * index.html under that path's rules, so /assets/* would keep that page for a year under a script's address. It reads
 * 100 rules at most, so the smallest files go without.
 */
const siteAssets = (): Plugin => ({
  name: 'player-site-assets',
  apply: (_, { command, mode }) => command === 'build' && mode !== 'package',
  transformIndexHtml(html) {
    // The handler has to precede the module and stylesheet it can recover.
    const start = readFileSync(new URL('./scripts/site-start.js', import.meta.url), 'utf8')
    return html.replace('</title>', () => `</title>\n    <script>\n${start}</script>`)
  },
  generateBundle(_, bundle) {
    const size = (file: string) => {
      const output = bundle[file]
      return (output.type === 'asset' ? output.source : output.code).length
    }
    const rules = Object.keys(bundle).filter(file => file.startsWith('assets/')).sort((a, b) => size(b) - size(a)).slice(0, 95)
      .map(file => `/${file}\n  Cache-Control: public, max-age=31536000, immutable\n`)
    this.emitFile({ type: 'asset', fileName: '_headers', source: rules.join('') })

    // Keep the earlier FFmpeg download for installed players. Only 9.1 goes in the current source bundle.
    const sources: Record<string, Uint8Array> = {}
    for (const path of [...files, 'decoder/ffmpeg-9.1.tar.xz', 'decoder/ffmpeg-7.1.3.tar.xz']) {
      if (!path.startsWith('decoder/')) continue
      const name = path.slice('decoder/'.length)
      const source = readFileSync(path)
      this.emitFile({ type: 'asset', fileName: 'cadence/' + name, source })
      if (name !== 'cadence-video.wasm' && name !== 'ffmpeg-7.1.3.tar.xz') sources[name] = source
    }
    const archive = zipSync(sources, { level: 0, mtime: new Date(2026, 11, 30) })
    this.emitFile({ type: 'asset', fileName: 'cadence/decoder-source.zip', source: archive })
  },
})

const licences = collectLicences()

// player.fkn.app. The library it consumes lives at src/lib and is built separately by
// vite.lib.config.ts, so this config never sees a library concern.
export default defineConfig({
  fmt: { semi: false, singleQuote: true },
  lint: {
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    rules: {
      'vite-plus/prefer-vite-plus-imports': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
    },
    options: { typeAware: true, typeCheck: true },
  },
  build: {
    target: 'esnext',
    outDir: 'build',
  },
  resolve: {
    // The app imports the library by its published name so it stays an honest consumer, but resolves
    // to the source, so a change to either shows up with no build step in between.
    alias: {
      buffer: 'buffer/',
      'rvfc-polyfill': fileURLToPath(new URL('./scripts/empty.mjs', import.meta.url)),
      '@banou/media-player': fileURLToPath(new URL('./src/lib/index.tsx', import.meta.url)),
    },
    dedupe: ['react', 'react-dom'],
  },
  worker: { plugins: licences.worker },
  plugins: lazyPlugins(() => [
    licences.main, licences.dev,
    react({
      jsxImportSource: '@emotion/react',
    }),
    siteAssets(),
  ]),
  server: {
    fs: {
      allow: ['..'],
    },
  },
  // Vite's default scan, named so that the browser tests scan it too: Vitest starts theirs from the test files, and a
  // missing file a test asks for is answered with this page (tests/optimize-deps.test.ts has what that cost). The widget's
  // page is only ever opened by a test, or by FKN.
  optimizeDeps: {
    entries: ['index.html', 'src/embed.ts'],
    // Vitest 5 leaves both React runtimes in the browser prebundle. Rolldown then inlines the production
    // runtime's undefined jsxDEV into Emotion, so the first JSX element throws before a test can render it.
    rolldownOptions: process.env.VITEST
      ? { transform: { define: { 'process.env.NODE_ENV': '"test"' } } }
      : undefined,
  },
  /**
   * Two kinds of project, because they prove different things.
   *
   * `unit` covers the pure parts in node. `browser` mounts the chrome in a real engine, which is the
   * only place the interesting claim can be tested at all: that a plain object drives the whole UI.
   * A jsdom shim would pass while proving nothing, since what is under test is video.js's own store
   * reacting to real events.
   */
  test: {
    attachmentsDir: '.vitest-attachments',
    // Vitest gives a wait 1 s, a test 5 to 15 s and a hook 10 to 30 s, which a busy machine needs more than. What passes
    // waits for none of them
    expect: { poll: { timeout: 10_000 } },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // most of them wait for a film to play, so more fit on GitHub's machine than it has processors
    maxWorkers: process.env.GITHUB_ACTIONS === 'true' ? 6 : undefined,
    // Vitest's own defaults, and a bound on a run that stops reporting, which no timeout of Vitest's covers
    reporters: [
      'default',
      ...process.env.GITHUB_ACTIONS === 'true' ? ['github-actions'] : [],
      fileURLToPath(new URL('./tests/stall-watchdog.ts', import.meta.url)),
    ],
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['tests/**/*.test.{ts,tsx}'],
          exclude: ['tests/**/*.browser.test.{ts,tsx}', ...noCards],
          globalSetup: 'tests/app/site.ts',
        },
      },
      {
        extends: true,
        test: {
          name: 'browser',
          include: ['tests/**/*.browser.test.{ts,tsx}'],
          exclude: ['tests/**/*.{autoplay,phone}.browser.test.{ts,tsx}', ...noCards],
          setupFiles: ['tests/park-pointer.ts'],
          browser: browser(),
        },
      },
      /**
       * A browser of its own, because user activation leaks across files: once any test file has clicked,
       * an AudioContext made in every later file starts running (measured 2026-10-11, Chrome 153), so an
       * autoplay hold can only be met in a browser nobody has clicked in yet.
       */
      {
        extends: true,
        test: {
          name: 'autoplay',
          include: ['tests/**/*.autoplay.browser.test.{ts,tsx}'],
          browser: browser(),
        },
      },
      // The same goes for a phone: once a test has made the browser one, nothing gives it its mouse back.
      {
        extends: true,
        test: {
          name: 'phone',
          include: ['tests/**/*.phone.browser.test.{ts,tsx}'],
          browser: browser(),
        },
      },
      /**
       * Firefox for the files that pin a Gecko behaviour, which the browser project also runs in Chromium as
       * the control. CI installs playwright's Firefox. Elsewhere it is opt-in: MEDIA_PLAYER_FIREFOX names a
       * playwright Firefox build, and MEDIA_PLAYER_FIREFOX_ALL=1 runs every cross-browser non-autoplay
       * browser test file (excluding CDP, W3C PiP window, WebAudio sync, and Chromium-only color-matrix specs). On NixOS an ffmpeg lib
       * directory has to be on LD_LIBRARY_PATH, without which Firefox has no H.264 (measured 2026-10-11,
       * Firefox 151), and for audio a libpulseaudio one, without which an AudioContext stays suspended
       * after a click (measured 2026-10-26, Firefox 157; verified live 2026-11-24 on volume-normalizer tests).
       */
      ...(process.env.CI || process.env.MEDIA_PLAYER_FIREFOX
        ? [{
          extends: true as const,
          test: {
            name: 'firefox',
            include: [
              firefoxAll
                ? 'tests/**/*.browser.test.{ts,tsx}'
                : 'tests/**/*.firefox.browser.test.{ts,tsx}',
            ],
            ...(firefoxAll
              ? {
                exclude: ['tests/**/*.{autoplay,phone}.browser.test.{ts,tsx}', ...chromiumOnlyTests],
              }
              : {}),
            setupFiles: ['tests/keep-focus.ts'],
            browser: browser('firefox'),
          },
        }]
        : []),
      /**
       * Safari's engine, with MEDIA_PLAYER_WEBKIT=1 on a Mac, where it has the codecs of the system. About 20 tests fail
       * there by their nature: a pressed button takes no focus, and no picture is painted for a paused seek.
       */
      ...(process.env.MEDIA_PLAYER_WEBKIT === '1'
        ? [{
          extends: true as const,
          test: {
            name: 'webkit',
            include: ['tests/**/*.browser.test.{ts,tsx}'],
            exclude: [
              'tests/**/*.{autoplay,phone}.browser.test.{ts,tsx}', ...chromiumOnlyTests,
              // no sound starts there without a press
              'tests/lib/audio/{loudness-analysis,sound-presets-player,volume-normalizer-player}.browser.test.tsx',
              // about subtitles drawn into the picture, while Safari has them in its own window over the film itself
              'tests/lib/engine/picture-in-picture.browser.test.ts',
            ],
            setupFiles: ['tests/keep-focus.ts'],
            browser: browser('webkit'),
          },
        }]
        : []),
    ],
  },
})
