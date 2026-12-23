import type { SoundOutput } from '../../audio/sound-output'
import type { PlayerMedia } from '../media'
import type { SoundOutputControl } from '../source-feature'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import {
  canFindOutputs, canSwitchOutput, chooseSoundOutput, chosenSoundOutput, findSoundOutputs, followSoundOutput, subscribeSoundOutput,
} from '../../audio/sound-output'

/** Plays `media` on the output the viewer chose for the page, and lets them choose another while it is `offered`. */
export const useSoundOutput = (media: PlayerMedia | null, offered: boolean): SoundOutputControl | null => {
  const chosen = useSyncExternalStore(subscribeSoundOutput, chosenSoundOutput)
  const [found, setFound] = useState<SoundOutput[]>()
  const [findable, setFindable] = useState(true)
  const element = media instanceof HTMLMediaElement && canSwitchOutput() ? media : null
  useEffect(() => element ? followSoundOutput(element) : undefined, [element])
  useEffect(() => { if (element) canFindOutputs().then(setFindable, () => {}) }, [element])
  const shown = !!element && offered && (findable || !!chosen)
  return useMemo(() => shown ? {
    chosen,
    outputs: chosen && !found?.some(({ id }) => id === chosen.id) ? [...found ?? [], chosen] : found,
    find: async () => setFound(await findSoundOutputs().catch(() => [])),
    choose: chooseSoundOutput,
  } : null, [shown, chosen, found])
}
