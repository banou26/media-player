import type { PictureControl } from '../source-feature'

import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { MenuPage, MenuRow, MenuSwitch } from './menu'

export const PicturePage = ({ picture, onBack }: { picture: PictureControl, onBack: () => void }) => {
  const { format, number } = useLabels()
  const snapshot = usePlayer((state) => state.snapshot)
  const minimalUi = usePlayer((state) => state.minimalUi)
  const { turn, mirror, fill, rotate, toggleMirror, setFill, reset } = picture
  return (
    <MenuPage title={format(LABELS.picture)} onBack={onBack}>
      <MenuRow
        label={format(LABELS.rotate)}
        value={number(turn, { style: 'unit', unit: 'degree', unitDisplay: 'narrow' })}
        onPress={rotate}
      />
      <MenuSwitch label={format(LABELS.mirror)} on={mirror} onChange={toggleMirror} />
      <MenuSwitch label={format(LABELS.fillScreen)} on={fill} onChange={setFill} />
      {reset ? <MenuRow label={format(LABELS.subtitleReset)} onPress={reset} /> : null}
      {snapshot ? (
        <MenuRow label={format(LABELS.saveScreenshot)} onPress={() => { void snapshot.capture(false).catch(() => {}) }} />
      ) : null}
      {snapshot?.hasSubtitles ? (
        <MenuRow label={format(LABELS.saveScreenshotWithSubtitles)} onPress={() => { void snapshot.capture(true).catch(() => {}) }} />
      ) : null}
      {minimalUi ? (
        <MenuSwitch label={format(LABELS.minimalUi)} on={minimalUi.enabled} onChange={minimalUi.setEnabled} />
      ) : null}
    </MenuPage>
  )
}
