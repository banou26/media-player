import type { AmbientCrop, AmbientCropState } from '../../../src/lib/ambient'

import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'

import {
  AMBIENT_CROP_CONFIRM_READBACKS,
  AMBIENT_CROP_RELAX_READBACKS,
  ambientBarOpacity,
  ambientOpacity,
  computeAmbientBakedCanvas,
  createAmbientRenderer,
  detectSymmetricBarCrop,
  nextStabilizedAmbientCrop,
} from '../../../src/lib/ambient'

test('independent hosts scale the same edge, filter and bleed in their own CSS units', () => {
  const root = createAmbientRenderer()
  const player = createAmbientRenderer({ unit: '--player-size' })
  const glow = player.computeAmbientGlowVars('around', 100, 'edge')
  assert.equal(glow.left, 'calc(-6.40 * var(--player-size))')
  assert.equal(glow.bleed, 'calc(22.80 * var(--player-size))')
  assert.equal(glow.filter, 'blur(calc(7.60 * var(--player-size))) saturate(1.65) brightness(1.08)')
  assert.equal(root.computeAmbientGlowVars('around', 100, 'edge').left, '-6.40rem')
  assert.equal(root.computeAmbientGlowVars('around', 100, 'edge', true).left, '-14.00rem')
  assert.equal(root.formatAmbientFilter(glow.filterSpec), 'blur(7.60rem) saturate(1.65) brightness(1.08)')
  const baked = computeAmbientBakedCanvas(760, 380, glow.filterSpec, 10)
  assert.deepEqual(baked, { width: 40, height: 20, filter: 'blur(4.00px) saturate(1.65) brightness(1.08)' })
})

test('a full-page backdrop replaces the bars and respects host visibility settings', () => {
  const state = { enabled: true, reducedMotion: false, fullscreen: false, hasFrame: true }
  assert.ok(ambientOpacity(state) > 0)
  assert.ok(ambientBarOpacity(state) > 0)
  assert.equal(ambientBarOpacity({ ...state, fullPage: true }), 0)
  assert.equal(ambientBarOpacity({ ...state, blocked: true }), 0)
  assert.ok(ambientBarOpacity({ ...state, fullscreen: true, allowFullscreen: true }) > 0)
  for (const change of [{ reducedMotion: true }, { docked: true }, { fullscreen: true }, { enabled: false }]) {
    assert.equal(ambientOpacity({ ...state, ...change }), 0)
    assert.equal(ambientBarOpacity({ ...state, ...change }), 0)
  }
})

test('black frames break a candidate streak without changing the confirmed crop', () => {
  const pixels = new Uint8ClampedArray(10 * 10 * 4)
  pixels.fill(255, 80, 320)
  const bars = detectSymmetricBarCrop(pixels, 10, 10)
  assert.deepEqual(bars, { x: 0, y: 2, w: 10, h: 6 })
  const full = { x: 0, y: 0, w: 10, h: 10 }
  let state: AmbientCropState = { crop: full, streak: 0 }
  const confirm = (crop: AmbientCrop, n: number) => {
    const previous = state.crop
    for (let i = 1; i < n; i++) {
      state = nextStabilizedAmbientCrop(state, crop)
      assert.deepEqual(state.crop, previous)
    }
    state = nextStabilizedAmbientCrop(state, crop)
    assert.deepEqual(state.crop, crop)
  }
  confirm(bars, AMBIENT_CROP_CONFIRM_READBACKS)
  state = nextStabilizedAmbientCrop(state, full)
  state = nextStabilizedAmbientCrop(state, full, { hasSignal: false })
  assert.equal(state.streak, 0)
  assert.deepEqual(state.crop, bars)
  confirm(full, AMBIENT_CROP_RELAX_READBACKS)
})
