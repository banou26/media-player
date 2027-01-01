import type { CSSProperties } from 'react'
import type { SoundPreset } from '@banou/media-player'
import type { Place } from '../settings/store'

import { useEffect, useState } from 'react'
import { FileText, Info, Minus, Plus, Trash2 } from 'lucide-react'

import { SOUND_PRESETS } from '../lib/audio/sound-presets'
import { SUBTITLE_FONT_NAMES, SUBTITLE_FONT_PRESETS, type SubtitleFontPreset } from '../lib/engine/subtitle-format'
import { LABELS } from '../lib/labels'
import { languageTag } from '../lib/language'
import { isAppleWebKit } from '../lib/utils/apple'
import { SUBTITLE_RENDER_HEIGHTS } from '../lib/utils/external-subtitles'
import { MAX_SEEK_STEP, MIN_SEEK_STEP } from '../lib/utils/seek-window'
import { followAccount, settings, useSettings, useSettingsPlace } from '../settings'
import { Button } from './controls'
import { useApp } from './workspace'

const names = new Intl.DisplayNames('en', { type: 'language' })
const LANGUAGES = 'ar cs da de el en es fi fr he hi hu id it ja ko ms nb nl pl pt ro ru sv th tr uk vi zh-Hans zh-Hant'.split(' ')
  .map(tag => ({ tag, name: names.of(tag)! })).sort((a, b) => a.name.localeCompare(b.name))

const Switch = ({ label, on, onChange }: { label: string, on: boolean, onChange: (on: boolean) => void }) => (
  <label className="setting">{label}
    <input type="checkbox" role="switch" checked={on} onChange={event => onChange(event.target.checked)} />
  </label>
)

const Language = ({ label, value, off, onChange }: {
  label: string, value: string | null | undefined, off?: string, onChange: (value: string | null) => void
}) => {
  const tag = languageTag(value ?? undefined)
  const known = LANGUAGES.find(language => language.tag === tag) ?? LANGUAGES.find(language => tag && language.tag === tag.split('-')[0])
  return (
    <label className="setting">{label}
      <select value={value === null ? 'off' : known?.tag ?? tag ?? ''} onChange={({ target }) => onChange(target.value === 'off' ? null : target.value)}>
        <option value="">As in the file</option>
        {off && <option value="off">{off}</option>}
        {tag && !known && <option value={tag}>{names.of(tag)}</option>}
        {LANGUAGES.map(({ tag, name }) => <option key={tag} value={tag}>{name}</option>)}
      </select>
    </label>
  )
}

const Stepper = ({ label, value, step, min, max, onChange }: {
  label: string, value: number, step: number, min: number, max: number, onChange: (value: number) => void
}) => {
  const move = (by: number) => onChange(Math.round(Math.min(max, Math.max(min, value + by)) * 100) / 100)
  return (
    <div className="setting" role="group" aria-label={label}>{label}
      <span className="stepper">
        <Button icon={Minus} label={label + ' down'} disabled={value <= min} onClick={() => move(-step)} />
        <output>{Math.round(value * 100)}%</output>
        <Button icon={Plus} label={label + ' up'} disabled={value >= max} onClick={() => move(step)} />
      </span>
    </div>
  )
}

const ACCOUNT: Record<Place, { state?: string, action?: 'signIn' | 'unlock', label?: string }> = {
  device: { action: 'signIn', label: 'Sign in' },
  locked: { action: 'unlock', label: 'Unlock' },
  account: { state: 'Synced' },
  unreachable: { state: 'Offline' },
}

const Account = () => {
  const { notify } = useApp()
  const [busy, setBusy] = useState(false)
  const place = useSettingsPlace()
  const { state, action, label } = place ? ACCOUNT[place] : {}
  useEffect(() => { void followAccount().catch(() => {}) }, [])
  return (
    <div className="setting">FKN account
      {action ? <Button className="secondary" disabled={busy} onClick={() => {
        setBusy(true)
        void followAccount().then(account => account[action]())
          .catch(() => notify('Could not reach FKN. Try again.')).finally(() => setBusy(false))
      }}>{label}</Button> : <span>{state}</span>}
    </div>
  )
}

export const Preferences = () => {
  const { library, patch, clearHistory, history, show } = useApp()
  const chosen = useSettings()
  const { change } = settings
  const {
    subtitleSize = 1,
    subtitleBackground = 0.75,
    simpleSubtitles = false,
    subtitlePosition = null,
    subtitleRenderHeight = 0,
    subtitleFont = 'none',
  } = chosen
  return (
    <>
      <section>
        <h3>Playback</h3>
        <Switch label="Play next automatically" on={chosen.autoplayNext ?? true} onChange={autoplayNext => change({ autoplayNext })} />
        <Switch label="Pause when tab is hidden" on={chosen.pauseOnHidden ?? false} onChange={pauseOnHidden => change({ pauseOnHidden })} />
        <Switch label="Auto picture in picture" on={chosen.autoPictureInPicture ?? false} onChange={autoPictureInPicture => change({ autoPictureInPicture })} />
        <Switch label={LABELS.minimalUi} on={chosen.minimalUi ?? false} onChange={minimalUi => change({ minimalUi })} />
        <Stepper label={LABELS.seekStep} value={chosen.seekStep ?? 5} step={1} min={MIN_SEEK_STEP} max={MAX_SEEK_STEP}
          onChange={seekStep => change({ seekStep })} />
        <Switch label="Remember playback progress" on={library.keepHistory} onChange={keepHistory => patch({ keepHistory })} />
        <Switch label="Ambient mode" on={chosen.ambientMode ?? true} onChange={ambientMode => change({ ambientMode })} />
        {!isAppleWebKit() && <>
          <Switch label="Normalize volume" on={chosen.normalizeVolume ?? true} onChange={normalizeVolume => change({ normalizeVolume })} />
          <label className="setting">{LABELS.sound}
            <select value={chosen.soundPreset ?? ''} onChange={({ target }) => change({ soundPreset: (target.value || null) as SoundPreset | null })}>
              <option value="">{LABELS.originalSound}</option>
              {SOUND_PRESETS.map(preset => <option key={preset} value={preset}>{LABELS[preset]}</option>)}
            </select>
          </label>
        </>}
        <Language label="Audio language" value={chosen.audioLanguage} onChange={language => change({ audioLanguage: language ?? '' })} />
      </section>
      <section>
        <h3>Subtitles</h3>
        <div className="subtitle-preview" style={{ '--size': subtitleSize, '--background': subtitleBackground } as CSSProperties}>
          <span>We still have time.</span>
        </div>
        <Language label="Subtitle language" value={chosen.subtitleLanguage} off="Off" onChange={subtitleLanguage => change({ subtitleLanguage })} />
        <Switch label="Show with audio in the same language" on={chosen.alwaysShowSubtitles ?? true}
          onChange={alwaysShowSubtitles => change({ alwaysShowSubtitles })} />
        <Stepper label="Text size" value={subtitleSize} step={0.1} min={0.5} max={2} onChange={subtitleSize => change({ subtitleSize })} />
        <Stepper label="Background" value={subtitleBackground} step={0.25} min={0} max={1}
          onChange={subtitleBackground => change({ subtitleBackground })} />
        <Switch label="Use this look for styled subtitles" on={simpleSubtitles} onChange={simpleSubtitles => change({ simpleSubtitles })} />
        <label className="setting">{LABELS.subtitleRenderResolution}
          <select value={String(subtitleRenderHeight)} onChange={({ target }) => change({ subtitleRenderHeight: Number(target.value) })}>
            {SUBTITLE_RENDER_HEIGHTS.map(height => (
              <option key={height} value={String(height)}>{height === 0 ? LABELS.subtitleRenderAuto : `${height}p`}</option>
            ))}
          </select>
        </label>
        <label className="setting">{LABELS.subtitleDialogueFont}
          <select value={subtitleFont} onChange={({ target }) => change({ subtitleFont: target.value as SubtitleFontPreset })}>
            {SUBTITLE_FONT_PRESETS.map(preset => (
              <option key={preset} value={preset}>{preset === 'none' ? LABELS.subtitleFontOriginal : SUBTITLE_FONT_NAMES[preset]}</option>
            ))}
          </select>
        </label>
        {subtitlePosition && <div className="setting">Position
          <Button className="secondary" onClick={() => change({ subtitlePosition: null })}>Reset</Button>
        </div>}
      </section>
      <section>
        <h3>Sync</h3>
        <Account />
      </section>
      <div className="settings-actions">
        <Button icon={Trash2} disabled={!Object.keys(history).length} onClick={clearHistory}>Clear history</Button>
        <Button icon={Info} onClick={() => show({ type: 'privacy' })}>Storage and privacy</Button>
        <Button icon={FileText} onClick={() => show({ type: 'licences' })}>Licences</Button>
      </div>
    </>
  )
}
