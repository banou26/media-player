import type { PlaybackOutput } from '../engine/playback'

/**
 * Playback's output, for an analysis that reads nothing of its own: `push` takes what playback's remuxer produced,
 * and `attach` hands a listener what follows for one input audio stream, starting with the last init segment and the
 * run in progress. `join` marks a run some of whose fragments went by before the listener was attached.
 */
export type PlaybackTap = {
  push: (output: PlaybackOutput) => void
  attach: (audioStreamIndex: number, listener: (output: PlaybackOutput, join?: boolean) => void) => () => void
  /** Video follows the current run independently of the selected audio track. A switchable layer can replay the most recent fragments of this run. */
  attachVideo: (listener: (output: PlaybackOutput) => void, options?: { bufferedEnd?: boolean, loadAhead?: number }) => () => void
  /** How many seconds the listener to the video needs loaded ahead of the playhead, 0 without one. */
  loadAhead: () => number
}

const withoutBufferedEnd = (output: PlaybackOutput): PlaybackOutput =>
  output.type === 'run' && output.bufferedEnd !== undefined
    ? { type: 'run', pts: output.pts, from: output.from }
    : output

export const createPlaybackTap = (replayBytes = 0): PlaybackTap => {
  let init: Extract<PlaybackOutput, { type: 'init' }> | undefined
  let run: { output: Extract<PlaybackOutput, { type: 'run' }>, begun: boolean } | undefined
  let listener: { audioStreamIndex: number, take: (output: PlaybackOutput, join?: boolean) => void } | undefined
  let video: { take: (output: PlaybackOutput) => void, bufferedEnd: boolean, loadAhead: number } | undefined
  const fragments: Extract<PlaybackOutput, { type: 'fragment' }>[] = []
  let bytes = 0, ended = false
  let bufferedEnd: Extract<PlaybackOutput, { type: 'buffered-end' }> | undefined
  const live = () => listener && init?.audioStreamIndex === listener.audioStreamIndex ? listener : undefined
  return {
    push: (output) => {
      if (output.type === 'init') {
        init = output
        run = undefined
      } else if (output.type === 'run') run = { output, begun: false }
      else if (output.type === 'fragment' && run) run.begun = true
      if (replayBytes) {
        if (output.type === 'init' || output.type === 'run') {
          fragments.length = 0
          bytes = 0
          ended = false
          bufferedEnd = undefined
        } else if (output.type === 'fragment' && run) {
          const size = output.data.byteLength
          while (fragments.length && (bytes + size > replayBytes || fragments.length >= 128)) {
            bytes -= fragments.shift()!.data.byteLength
          }
          if (size && size <= replayBytes) {
            fragments.push({ type: 'fragment', data: output.data.slice(0) })
            bytes += size
          }
        } else if (output.type === 'end') {
          ended = true
          bufferedEnd = undefined
        } else if (output.type === 'buffered-end') bufferedEnd = output
      }
      if (output.type !== 'buffered-end') live()?.take(withoutBufferedEnd(output))
      if (video && (output.type !== 'buffered-end' || video.bufferedEnd)) {
        video.take(video.bufferedEnd ? output : withoutBufferedEnd(output))
      }
    },
    attach: (audioStreamIndex, take) => {
      const mine = { audioStreamIndex, take }
      listener = mine
      if (live() && init) {
        take(init)
        if (run) take(withoutBufferedEnd(run.output), run.begun)
      }
      return () => { if (listener === mine) listener = undefined }
    },
    attachVideo: (take, options) => {
      const wantBufferedEnd = !!options?.bufferedEnd
      const mine = { take, bufferedEnd: wantBufferedEnd, loadAhead: options?.loadAhead ?? 0 }
      video = mine
      if (init) {
        take(init)
        if (run) {
          take(wantBufferedEnd ? run.output : withoutBufferedEnd(run.output))
          for (const part of fragments) take(part)
          if (ended) take({ type: 'end' })
          else if (bufferedEnd && wantBufferedEnd) take(bufferedEnd)
        }
      }
      return () => { if (video === mine) video = undefined }
    },
    loadAhead: () => video?.loadAhead ?? 0,
  }
}
