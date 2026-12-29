import { expect, it } from 'vite-plus/test'

import { describeCadenceReason } from '../../../src/lib/cadence/reason'

it('translates raw still and timing verdicts to concise viewer descriptions', () => {
  expect(describeCadenceReason({ reason: 'bound' })).toBe('no clear camera movement')
  expect(describeCadenceReason({ reason: 'stopped' })).toBe('no clear camera movement')
  expect(describeCadenceReason({ reason: 'still' })).toBe('no clear camera movement')
  expect(describeCadenceReason({ reason: 'short' })).toBe('scene too short')
  expect(describeCadenceReason({ reason: 'one frame' })).toBe('scene too short')
  expect(describeCadenceReason({ reason: 'already playing' })).toBe('checks did not finish before playback')
  expect(describeCadenceReason({ reason: 'not enough time' })).toBe('checks did not finish before playback')
  expect(describeCadenceReason({ reason: 'skipped to keep up' })).toBe('skipped smoothing to keep up')
  expect(describeCadenceReason({ reason: 'partial shot' })).toBe('missing start of scene')
  expect(describeCadenceReason({ reason: 'long shot' })).toBe('scene too long')
  expect(describeCadenceReason({ reason: 'long-shot analysis off' })).toBe('scene too long')
  expect(describeCadenceReason({ reason: 'incomplete long-shot plan' })).toBe('checks did not finish before playback')
  expect(describeCadenceReason({ reason: 'piece frames missing' })).toBe('missing part of scene')
})

it('summarizes disabled-layer reasons using decision independentPercent or parsed percent without mentioning layers', () => {
  const fromDecision = describeCadenceReason({
    reason: 'layers are switched off: 2.85% of the frame stays still over one moving track',
    independentPercent: 2.912,
  })
  expect(fromDecision).toBe('2.91% independent motion')
  expect(fromDecision).not.toContain('layers')

  const parsedFallback = describeCadenceReason({
    reason: 'layers are switched off: 2.91% of the frame stays still over one moving track',
  })
  expect(parsedFallback).toBe('2.91% independent motion')
  expect(parsedFallback).not.toContain('layers')

  for (const raw of ['layers are switched off', 'layers are switched off: the held drawing is not tried under layers']) {
    const generic = describeCadenceReason({ reason: raw })
    expect(generic).toBe('independent motion')
    expect(generic).not.toContain('layers')
  }
})

it('preserves other meaningful reasons and ignores blank reasons', () => {
  expect(describeCadenceReason({ reason: '2.18% independent motion' })).toBe('2.18% independent motion')
  expect(describeCadenceReason({ reason: 'original mode' })).toBe('original mode')
  expect(describeCadenceReason({ reason: 'unsupported transform' })).toBe('unsupported transform')
  expect(describeCadenceReason({ reason: 'no moving track was found' })).toBe('no moving track was found')
  expect(describeCadenceReason({ reason: '   ' })).toBe('')
})
