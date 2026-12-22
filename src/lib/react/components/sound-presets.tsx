import type { SoundPreset } from '../../audio/sound-presets'

import { SOUND_PRESETS } from '../../audio/sound-presets'
import { LABELS } from '../../labels'
import { useLabels } from '../labels'
import { usePlayer } from '../player'
import { TrackMenu } from './track-menu'

/** The settings menu's "Sound" page. It stays open after a choice, so the viewer can compare them. */
export const SoundPresetsMenu = ({ onBack }: { onBack: () => void }) => {
  const { format } = useLabels()
  const presets = usePlayer((state) => state.soundPresets)
  if (!presets) return null
  return (
    <TrackMenu
      title={format(LABELS.sound)}
      offLabel={format(LABELS.originalSound)}
      tracks={SOUND_PRESETS.map((id) => ({ id, label: format(LABELS[id]) }))}
      selected={presets.chosen ?? undefined}
      onSelect={(id) => presets.choose((id ?? null) as SoundPreset | null)}
      onBack={onBack}
    />
  )
}
