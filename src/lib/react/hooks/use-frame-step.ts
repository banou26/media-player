import type { PlayerMedia } from '../media'

import { useEffect, useRef } from 'react'

import { softwareSurfaces } from '../../engine/video-surface'
import { usePlayer } from '../player'

/** Film's frame, until the media's rate is known or playback provides enough gaps. */
const FALLBACK_FRAME = 1001 / 24000
/** Floor on inter-frame gaps so duplicate or zero-delta callbacks are ignored while up to 240 fps fits. */
export const MIN_FRAME_GAP = 1 / 250
const MAX_KNOWN_FPS = 240
/** Do not subdivide dropped-frame gaps below ~65 fps so true VFR streams (for example 24/30 fps) stay intact. */
const MIN_SUBDIVIDED_FRAME = 1 / 65
const MAX_SUBDIVIDE = 6

/**
 * Estimates one video frame's duration in seconds.
 *
 * Uses the container frame rate when valid so stepping works immediately before playing and stays exact even if every
 * playback interval dropped frames. Otherwise infers the fundamental frame period from recorded `mediaTime` gaps,
 * dividing the shortest gap cluster by `1..MAX_SUBDIVIDE` when dropped frames eliminate true 1-frame gaps.
 */
export const estimateFrameLength = (gaps: readonly number[], knownFrameRate?: number): number => {
  if (knownFrameRate !== undefined && Number.isFinite(knownFrameRate) && knownFrameRate >= 1 && knownFrameRate <= MAX_KNOWN_FPS) {
    return 1 / knownFrameRate
  }
  const valid = gaps.filter((gap) => Number.isFinite(gap) && gap >= MIN_FRAME_GAP)
  if (valid.length < 5) return FALLBACK_FRAME
  const sorted = [...valid].sort((a, b) => a - b)
  const short = sorted[0]!
  // Matroska millisecond timestamps give gaps of 41 and 42 ms for a 41.708 ms frame: steps by 42 alone drift by a
  // frame within about 65, steps by the mean of the shortest cluster do not, without merging a 30/24 fps VFR step.
  const clusterTolerance = Math.min(short / 4, Math.max(0.002, short * 0.15))
  const near = sorted.filter((gap) => Math.abs(gap - short) <= clusterTolerance)
  const base = near.reduce((sum, gap) => sum + gap, 0) / near.length
  for (let d = 1; d <= MAX_SUBDIVIDE; d++) {
    const initial = base / d
    if (d > 1 && initial < MIN_SUBDIVIDED_FRAME) break
    let initGapSum = 0
    let initFrameSum = 0
    for (const gap of sorted) {
      const k = Math.round(gap / initial)
      if (k >= 1 && Math.abs(gap - k * initial) <= 0.3 * initial) {
        initGapSum += gap
        initFrameSum += k
      }
    }
    if (initFrameSum === 0) continue
    const candidate = initGapSum / initFrameSum
    if (candidate < MIN_FRAME_GAP || (d > 1 && candidate < MIN_SUBDIVIDED_FRAME)) continue
    const tolerance = Math.min(0.0025, 0.2 * candidate)
    let matchedCount = 0
    let matchedGapSum = 0
    let matchedFrameSum = 0
    for (const gap of sorted) {
      const k = Math.round(gap / candidate)
      if (k >= 1 && Math.abs(gap - k * candidate) <= tolerance) {
        matchedCount++
        matchedGapSum += gap
        matchedFrameSum += k
      }
    }
    if (matchedCount / sorted.length >= 0.95 && matchedFrameSum > 0) {
      return matchedGapSum / matchedFrameSum
    }
  }
  return base
}

const presented = (video: HTMLVideoElement, timeout: number) => new Promise<void>((done) => {
  const timer = setTimeout(done, timeout)
  video.requestVideoFrameCallback(() => { clearTimeout(timer); done() })
})

/**
 * The media time of the frame on screen, which can be later than the last one reported: a busy Chrome hears too late that
 * the next report is wanted, and a pause then leaves out the frames shown meanwhile (3 on GitHub's runner, where a step
 * forward went back, 2026-12-22). There the frame itself has its time. Firefox 153 stamps it with next to 0, and so does
 * Safari 26.5 for a plain file.
 */
const shownTime = (video: HTMLVideoElement, reported: number) => {
  try {
    const frame = new VideoFrame(video)
    const { timestamp } = frame
    frame.close()
    return Math.max(reported, timestamp / 1e6)
  } catch {
    // a video from another origin may not be read
    return reported
  }
}

// one press waits for the step on its way, so two quick presses move two frames, and the rest are dropped, so a held key
// steps as fast as frames land
const oneAtATime = (step: (direction: 1 | -1) => Promise<void>) => {
  let busy = false
  let next: 1 | -1 | undefined
  const run = async (direction: 1 | -1) => {
    if (busy) { next = direction; return }
    busy = true
    try {
      await step(direction)
    } finally {
      busy = false
      const queued = next
      next = undefined
      if (queued) void run(queued)
    }
  }
  return run
}

/**
 * Offers `stepFrame` for a media whose frames this document can see, one with `requestVideoFrameCallback`.
 *
 * Paused by a seek, the element shows the frame holding `currentTime` (Chrome 155 and Firefox 157), so a step is
 * `currentTime` plus or minus a frame. Paused from playing, Chrome shows the frame after that one in 15 of 40 pauses,
 * so the step starts from the time of that frame and aims at the middle of the next one. A frame a seek presented is
 * never read for its time: Firefox reports the seek's target as its `mediaTime`.
 *
 * The frame's length prefers the container frame rate when known to the local pipeline, and otherwise estimates the
 * base frame period from consecutive `requestVideoFrameCallback` gaps while playing at up to 1x so dropped display
 * frames do not inflate the step into a multi-frame jump. Faster than 1x, a 60 Hz display presents every other frame of
 * a 60 fps file. A step while a seek is on its way, or waits for its data, starts from that seek's target.
 *
 * A media without `requestVideoFrameCallback` is stepped by `hostStep`, when its host can step it.
 */
export const useFrameStep = (media: PlayerMedia | null, hostStep?: (direction: 1 | -1) => Promise<void>) => {
  const player = usePlayer()
  const setSourceState = usePlayer((state) => state.setSourceState)
  const host = useRef(hostStep)
  host.current = hostStep
  const hosted = !!hostStep
  useEffect(() => {
    const video = media as HTMLVideoElement | null
    if (!video) return
    if (typeof video.requestVideoFrameCallback !== 'function') {
      if (!hosted) return
      setSourceState({
        stepFrame: oneAtATime(async (direction) => {
          try {
            await host.current?.(direction)
          } catch (error) {
            console.warn('the host could not step a frame', error)
          }
        }),
      })
      return () => setSourceState({ stepFrame: undefined })
    }

    let played: VideoFrameCallbackMetadata | undefined
    let bySeek = false
    const gaps: number[] = []
    const onSeeking = () => { bySeek = true; played = undefined }
    let settleLanding = () => {}
    // a new media on the same element, or a rebuild of this one: its load ends a step's seek with no seeked (Chrome 156
    // and Firefox 157)
    const onEmptied = () => { played = undefined; gaps.length = 0; settleLanding() }
    video.addEventListener('seeking', onSeeking)
    video.addEventListener('emptied', onEmptied)
    let handle = 0
    const onFrame = (_: number, frame: VideoFrameCallbackMetadata) => {
      const fromSeek = bySeek
      // the first frame once a seek has landed while playing can still be the seek's own
      if (!video.paused && !video.seeking) bySeek = false
      if (
        !fromSeek && !video.paused && video.playbackRate <= 1 &&
        played && frame.presentedFrames === played.presentedFrames + 1
      ) {
        const gap = frame.mediaTime - played.mediaTime
        if (gap >= MIN_FRAME_GAP) {
          gaps.push(gap)
          if (gaps.length > 60) gaps.shift()
        }
      }
      // where the player draws the film, the element has no frame of it
      played = fromSeek || softwareSurfaces.has(video) ? undefined : frame
      handle = video.requestVideoFrameCallback(onFrame)
    }
    handle = video.requestVideoFrameCallback(onFrame)

    let active = true
    const stepFrame = oneAtATime(async (direction) => {
      // a press queued behind a step still landing when the player went away, whose store is destroyed by now
      if (!active) return
      // nothing to step from while a new media or a rebuild has emptied the element: its currentTime reads 0 until a
      // media is back. This also drops a press that was waiting for a step the load ended
      if (video.readyState === HTMLMediaElement.HAVE_NOTHING) return
      if (!video.paused) {
        video.pause()
        // Chrome can still report the frame on screen after the pause
        await presented(video, 100)
        if (!active) return
      }
      const length = estimateFrameLength(gaps, player.state.frameRate)
      // off `state`: the store has a getter only for the fields it was created with
      const pending = player.state.seekingTo
      // `seeking` turns true as `currentTime` is set, but the event that clears `played` is queued, so a key handled
      // before it would step from the last frame played (Chrome 156 and Firefox 153, 2026-11-21)
      const target = pending !== undefined
        ? pending + direction * length
        : played && !video.seeking
          ? shownTime(video, played.mediaTime) + (direction > 0 ? 1.5 : -0.5) * length
          : video.currentTime + direction * length
      const time = Math.max(0, Math.min(target, video.duration || target))
      // Only a backstop for a seek that never lands, as the chrome's seek display has: in Firefox 157 on one loaded CPU a
      // step at the end of a GOP took up to 1.96 s to land, and a next step sent at 1 s left its frame unshown (2026-11-20)
      const landed = new Promise<void>((done) => {
        const settle = () => { clearTimeout(timer); video.removeEventListener('seeked', settle); done() }
        const timer = setTimeout(settle, 15_000)
        settleLanding = settle
        video.addEventListener('seeked', settle)
      })
      const { requestSeek } = player.state
      if (requestSeek) requestSeek(time)
      else video.currentTime = time
      await landed
    })
    setSourceState({ stepFrame })
    return () => {
      active = false
      video.removeEventListener('seeking', onSeeking)
      video.removeEventListener('emptied', onEmptied)
      video.cancelVideoFrameCallback(handle)
      setSourceState({ stepFrame: undefined })
    }
  }, [media, hosted, player, setSourceState])
}
