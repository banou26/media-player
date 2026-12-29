import type { CadenceDecision } from '@banou/cadence'

const exactReasons: Record<string, string> = {
  bound: 'no clear camera movement',
  stopped: 'no clear camera movement',
  still: 'no clear camera movement',
  short: 'scene too short',
  'one frame': 'scene too short',
  'already playing': 'checks did not finish before playback',
  'not enough time': 'checks did not finish before playback',
  'skipped to keep up': 'skipped smoothing to keep up',
  'incomplete long-shot plan': 'checks did not finish before playback',
  'partial shot': 'missing start of scene',
  'piece frames missing': 'missing part of scene',
  'long shot': 'scene too long',
  'long-shot analysis off': 'scene too long',
}

/** Map raw Cadence worker reason strings to concise viewer-facing status phrases. */
export const describeCadenceReason = (decision: Pick<CadenceDecision, 'reason' | 'independentPercent'>): string => {
  const raw = decision.reason.trim()
  if (!raw) return ''
  const lower = raw.toLowerCase()
  const mapped = exactReasons[lower]
  if (mapped) return mapped
  if (lower === 'layers are switched off' || lower.startsWith('layers are switched off:')) {
    if (typeof decision.independentPercent === 'number' && Number.isFinite(decision.independentPercent)) {
      return `${decision.independentPercent.toFixed(2)}% independent motion`
    }
    const match = /^layers are switched off:\s*(\d+(?:\.\d+)?)%/i.exec(raw)
    if (match) return `${match[1]}% independent motion`
    return 'independent motion'
  }
  return raw
}
