import type { useMenu } from './track-menu'

import { LABELS } from '../../labels'
import { useLabels } from '../labels'
import { usePlayer } from '../player'
import { TrackMenu } from './track-menu'

type Menu = Pick<ReturnType<typeof useMenu>, 'pending' | 'failed' | 'runSelect'>

/** The settings menu's "Sound output" page. */
export const SoundOutputMenu = ({ onBack, pending, failed, runSelect }: Menu & { onBack: () => void }) => {
  const { format } = useLabels()
  const output = usePlayer((state) => state.soundOutput)
  if (!output) return null
  const { chosen, outputs, choose } = output
  return (
    <TrackMenu
      title={format(LABELS.soundOutput)}
      offLabel={format(LABELS.systemDefault)}
      tracks={outputs ?? []}
      selected={chosen?.id}
      onSelect={(id) => runSelect(id ?? null, () => choose(outputs?.find((one) => one.id === id) ?? null))}
      onBack={onBack}
      pending={pending}
      failed={failed}
      footerAction={outputs?.length === 0 ? <div className='no-hover unavailable'>{format(LABELS.noOutputs)}</div> : null}
    />
  )
}
