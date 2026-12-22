import type { PictureControl } from '../source-feature'

import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { MenuPage, MenuRow, MenuSwitch } from './menu'

export const PicturePage = ({ picture, onBack }: { picture: PictureControl, onBack: () => void }) => {
  const { format, number } = useLabels()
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
    </MenuPage>
  )
}
