import type { PlaybackOutput } from '../../../src/lib/engine/playback'

import { describe, expect, it } from 'vite-plus/test'

import { createPlaybackTap } from '../../../src/lib/audio/playback-tap'

const init = (audioStreamIndex: number): PlaybackOutput =>
  ({ type: 'init', data: new ArrayBuffer(8), audioMimeType: 'mp4a.40.2', audioStreamIndex })
const run = (from: number): PlaybackOutput => ({ type: 'run', pts: -10, from })
const fragment = (): PlaybackOutput => ({ type: 'fragment', data: new ArrayBuffer(4) })

const listen = () => {
  const seen: string[] = []
  const take = (output: PlaybackOutput, join?: boolean) => {
    seen.push(output.type === 'run' ? `run ${output.from} at ${output.pts}${join ? ' join' : ''}` : output.type === 'init' ? `init ${output.audioStreamIndex}` : output.type)
  }
  return { seen, take }
}

describe('the playback tap', () => {
  it('lets a video layer join after a fragment and follow audio changes independently', () => {
    const tap = createPlaybackTap()
    const audio = listen()
    const a = listen(), b = listen()
    tap.attach(1, audio.take)
    for (const output of [init(1), run(10), fragment()]) tap.push(output)
    const detach = tap.attachVideo(a.take)
    const end = tap.attachVideo(b.take)
    detach()
    for (const output of [init(2), run(15), fragment()]) tap.push(output)
    end()
    tap.push(fragment())
    expect(audio.seen).toEqual(['init 1', 'run 10 at -10', 'fragment'])
    expect(a.seen).toEqual(['init 1', 'run 10 at -10'])
    expect(b.seen).toEqual(['init 1', 'run 10 at -10', 'init 2', 'run 15 at -10', 'fragment'])
  })

  it('hands an analysis attached before playback starts all of it, the first run from its start', () => {
    const tap = createPlaybackTap()
    const { seen, take } = listen()
    tap.attach(1, take)
    for (const output of [init(1), run(0), fragment(), fragment(), run(30), fragment(), { type: 'end' } as const]) tap.push(output)
    expect(seen).toEqual(['init 1', 'run 0 at -10', 'fragment', 'fragment', 'run 30 at -10', 'fragment', 'end'])
  })

  it('starts one attached late with the init and the run in progress, joined once fragments of it went by', () => {
    const tap = createPlaybackTap()
    tap.push(init(1))
    tap.push(run(12.5))
    const before = listen()
    tap.attach(1, before.take)
    expect(before.seen).toEqual(['init 1', 'run 12.5 at -10'])

    tap.push(fragment())
    const late = listen()
    tap.attach(1, late.take)
    tap.push(fragment())
    expect(late.seen).toEqual(['init 1', 'run 12.5 at -10 join', 'fragment'])
  })

  it('hands nothing of another audio stream, nor anything once detached', () => {
    const tap = createPlaybackTap()
    const { seen, take } = listen()
    const detach = tap.attach(1, take)
    for (const output of [init(2), run(0), fragment()]) tap.push(output)
    // the control: the same outputs for its own stream reach it
    for (const output of [init(1), run(0), fragment()]) tap.push(output)
    expect(seen).toEqual(['init 1', 'run 0 at -10', 'fragment'])

    detach()
    tap.push(fragment())
    expect(seen).toHaveLength(3)
    const again = listen()
    tap.attach(1, again.take)
    expect(again.seen).toEqual(['init 1', 'run 0 at -10 join'])
  })
})

it('bounds switch-on replay by bytes, copies the media and forgets the previous run on seek', () => {
  const tap = createPlaybackTap(8)
  const first = new Uint8Array([1, 2, 3, 4])
  tap.push(init(1))
  tap.push(run(0))
  tap.push(fragment())
  tap.push({ type: 'fragment', data: first.buffer })
  tap.push(fragment())
  first.fill(0)
  tap.push({ type: 'end' })
  const replay: PlaybackOutput[] = []
  tap.attachVideo((e) => replay.push(e))()
  expect(replay.map((e) => e.type)).toEqual(['init', 'run', 'fragment', 'fragment', 'end'])
  expect(replay[2]).toEqual({ type: 'fragment', data: new Uint8Array([1, 2, 3, 4]).buffer })
  tap.push(run(35))
  const current = listen()
  tap.attachVideo(current.take)
  expect(current.seen).toEqual(['init 1', 'run 35 at -10'])
})

it('says how far ahead the video listener needs the film, as long as there is one', () => {
  const tap = createPlaybackTap()
  expect(tap.loadAhead()).toBe(0)
  const detach = tap.attachVideo(() => {}, { loadAhead: 45 })
  expect(tap.loadAhead()).toBe(45)
  tap.attachVideo(() => {})
  expect(tap.loadAhead()).toBe(0)
  detach()
  tap.attachVideo(() => {}, { loadAhead: 60 })()
  expect(tap.loadAhead()).toBe(0)
})

it('forwards and replays bufferedEnd only to video listeners that opt in', () => {
  const tap = createPlaybackTap(64)
  const audioEvents: PlaybackOutput[] = []
  const plainVideo: PlaybackOutput[] = []
  const optedInLive: PlaybackOutput[] = []

  tap.attach(1, (o) => audioEvents.push(o))
  tap.attachVideo((o) => plainVideo.push(o))

  tap.push(init(1))
  tap.push({ type: 'run', pts: -10, from: 0, bufferedEnd: { from: 40.5, to: 58.5 } })
  tap.push(fragment())
  tap.push({ type: 'buffered-end', from: 40.5, to: 58.5 })

  expect(audioEvents.map((o) => o.type)).toEqual(['init', 'run', 'fragment'])
  expect(audioEvents[1]).toEqual({ type: 'run', pts: -10, from: 0 })
  expect(plainVideo.map((o) => o.type)).toEqual(['init', 'run', 'fragment'])
  expect(plainVideo[1]).toEqual({ type: 'run', pts: -10, from: 0 })

  const latePlain: PlaybackOutput[] = []
  tap.attachVideo((o) => latePlain.push(o))()
  expect(latePlain.map((o) => o.type)).toEqual(['init', 'run', 'fragment'])
  expect(latePlain[1]).toEqual({ type: 'run', pts: -10, from: 0 })

  const lateOptIn: PlaybackOutput[] = []
  tap.attachVideo((o) => lateOptIn.push(o), { bufferedEnd: true })()
  expect(lateOptIn.map((o) => o.type)).toEqual(['init', 'run', 'fragment', 'buffered-end'])
  expect(lateOptIn[1]).toEqual({ type: 'run', pts: -10, from: 0, bufferedEnd: { from: 40.5, to: 58.5 } })
  expect(lateOptIn[3]).toEqual({ type: 'buffered-end', from: 40.5, to: 58.5 })

  const detachLive = tap.attachVideo((o) => optedInLive.push(o), { bufferedEnd: true })
  tap.push(run(10))
  const afterReset: PlaybackOutput[] = []
  tap.attachVideo((o) => afterReset.push(o), { bufferedEnd: true })()
  expect(afterReset.map((o) => o.type)).toEqual(['init', 'run'])
  expect(optedInLive.some((o) => o.type === 'run' && o.from === 10 && o.bufferedEnd === undefined)).toBe(true)
  detachLive()
})
