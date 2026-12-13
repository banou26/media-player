import { usePlayerCadence } from '../cadence'
import type { ExternalSubtitleTrack, MediaPlayerSource, RemuxerInput } from '@banou/media-player'

import { useCallback, useEffect, useRef, useState } from 'react'
import { css } from '@emotion/react'

import MediaPlayer, { inputToRemuxerInput, isSubtitleFile, readDroppedSubtitleFiles } from '@banou/media-player'
import { playerAssets } from '../asset-urls'

const style = css`
  position: relative;
  isolation: isolate;
  height: 100%;
  width: 100%;
  background: #000;

  /* The empty player is deliberately bare, so there is no chrome at rest. This appears only while a
     file is actually over the window, and goes away with it. */
  .drop-hint {
    position: absolute;
    inset: 0;
    z-index: 5;
    pointer-events: none;
    border: 2px dashed rgba(255, 255, 255, 0.35);
    background: rgba(255, 0, 51, 0.06);
  }

  /* Covers the picture while nothing is loaded, so a click anywhere opens a file. Not rendered once a
     source exists, which leaves the player's own click-to-pause alone. */
  .picker {
    position: absolute;
    inset: 0;
    z-index: 3;
    cursor: pointer;
  }

  .source-error {
    position: absolute;
    inset: auto 0 12%;
    z-index: 4;
    padding: 0 2rem;
    text-align: center;
    color: #ff8080;
    font-size: 1.4rem;
    text-shadow: 0 0 4px rgba(0, 0, 0, 1);
    pointer-events: none;
  }
`

// Dev only: lets a benchmark drive both arms of the seek change without rebuilding.
const seekBudgetParam = () => {
  const raw = new URLSearchParams(window.location.search).get('seekBudget')
  return raw === null ? undefined : Number(raw)
}

/*
 * Dev only: make reads late, which a local file never is.
 *
 * The firefox decoder wedge needs the buffer to actually run dry, and a file read from disk answers
 * instantly, so the fault cannot happen at all here. Measured on a standalone rig: 4 wedges in 4
 * with a throttle, 0 in 6 without one. Over a torrent this lateness comes free; on this route it has
 * to be manufactured or the whole rig quietly tests nothing.
 */
// `?seekDebug=1` makes every seek report what it did, which is how someone else's reproduction
// becomes evidence rather than an anecdote
if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('seekDebug')) {
  ;(window as unknown as { __mediaPlayerSeekDebug: boolean }).__mediaPlayerSeekDebug = true
}

const readDelayParam = () => Number(new URLSearchParams(window.location.search).get('readDelay') ?? 0)
/** Dev convenience: `?src=/chapters.mkv` opens a file on load, so a case can be linked to. */
const srcParam = () => new URLSearchParams(window.location.search).get('src')

const slowRead = (read: RemuxerInput['read'], delay: number): RemuxerInput['read'] =>
  delay > 0
    ? async (offset, size) => {
        await new Promise((resolve) => setTimeout(resolve, delay))
        return read(offset, size)
      }
    : read

export const Home = () => {
  const cadence = usePlayerCadence()
  const [source, setSource] = useState<RemuxerInput | null>(null)
  const [externalSubtitles, setExternalSubtitles] = useState<ExternalSubtitleTrack[]>([])
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const open = useCallback(async (next: Parameters<typeof inputToRemuxerInput>[0]) => {
    setError(null)
    setExternalSubtitles([])
    try {
      setSource(await inputToRemuxerInput(next))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  const openFile = useCallback((file: File, subtitles?: File[]) => {
    setError(null)
    setExternalSubtitles([])
    void Promise.all([
      inputToRemuxerInput({ blob: file, name: file.name }),
      subtitles?.length ? readDroppedSubtitleFiles(subtitles) : Promise.resolve([]),
    ]).then(([nextSource, tracks]) => {
      setSource(nextSource)
      setExternalSubtitles(tracks)
    }).catch((cause) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }, [])

  useEffect(() => {
    const src = srcParam()
    if (!src) return
    const url = new URL(src, window.location.href).toString()
    void open({ url, name: decodeURIComponent(url.split('/').pop() || '') })
  }, [open])

  useEffect(() => {
    const over = (event: DragEvent) => { event.preventDefault(); setDragging(true) }
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false) }
    const drop = (event: DragEvent) => {
      event.preventDefault()
      setDragging(false)
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (!files.length) return
      const subtitleFiles = files.filter(isSubtitleFile)
      const mediaFile = files.find((file) => !isSubtitleFile(file))
      if (source && !mediaFile && subtitleFiles.length) return
      if (mediaFile) openFile(mediaFile, subtitleFiles)
    }

    const paste = (event: ClipboardEvent) => {
      const file = event.clipboardData?.files?.[0]
      if (file) { void openFile(file); return }
      const text = event.clipboardData?.getData('text')?.trim()
      if (!text) return
      try {
        const url = new URL(text)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return
        void open({ url: text, name: decodeURIComponent(url.pathname.split('/').pop() || '') })
      } catch {}
    }
    document.addEventListener('dragover', over)
    document.addEventListener('dragleave', leave)
    document.addEventListener('drop', drop)
    document.addEventListener('paste', paste)
    return () => {
      document.removeEventListener('dragover', over)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('drop', drop)
      document.removeEventListener('paste', paste)
    }
  }, [open, openFile, source])

  // named rather than spread inline, because an inline ternary widens to two optional keys
  const sourceProps: MediaPlayerSource = source
    ? { read: slowRead(source.read, readDelayParam()), size: source.length, readsDownload: source.readsDownload }
    : {}

  return (
    <div css={style}>
      <MediaPlayer
        {...playerAssets}
        {...sourceProps}
        title={source?.name}
        externalSubtitles={externalSubtitles}
        seekPrepareBudgetMs={seekBudgetParam()}
        videoLayer={cadence}
        ambientMode
        autoplay
      >
        {source
          ? null
          : (
            <div
              className="picker"
              onClick={(event) => { event.stopPropagation(); inputRef.current?.click() }}
            />
          )}
        {error ? <div className="source-error">{error}</div> : null}
      </MediaPlayer>
      {dragging ? <div className="drop-hint" /> : null}
      <input
        ref={inputRef}
        type="file"
        accept="video/*,.mkv,.avi,.ts,.mov,.webm,.flv,.ogv,.m2ts"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) openFile(file)
        }}
      />
    </div>
  )
}

export default Home
