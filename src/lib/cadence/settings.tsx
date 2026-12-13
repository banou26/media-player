import type { CadenceAction, CadenceCheck, CadenceChecks } from '@banou/cadence'
import type { Preferences } from './preferences'

import { css } from '@emotion/react'
import { Info } from 'lucide-react'
import { useEffect, useId, useState } from 'react'

const style = css`
  &.cadence {
    display: grid;
    gap: 4px;
    padding: 6px 12px 12px;
    box-sizing: border-box;
    color-scheme: dark;
    font-size: 13px;
    flex-shrink: 0;
    min-width: 0;
  }
  .row, .pair { display: flex; gap: 6px; align-items: center; }
  .row { justify-content: space-between; min-height: 36px; }
  .pair { justify-content: start; }
  button, select, input { color: inherit; font: inherit; border-radius: 5px; }
  button, select { cursor: pointer; }
  button:focus-visible, select:focus-visible, input:focus-visible { outline: 2px solid #fff; }
  select, input[type=number] {
    background: #363636;
    min-height: 30px;
    padding: 3px 6px;
    border: 1px solid #555;
    box-sizing: border-box;
  }
  input[type=number] { width: 76px; text-align: end; font-variant-numeric: tabular-nums; }
  input:invalid { border-color: #fc9; }
  input[type=checkbox] { width: 18px; height: 18px; accent-color: white; }
  button.info { padding: 6px; }
  button.info svg { width: 16px; height: 16px; }
  button.reset { padding: 6px 0; font-size: 12px; text-decoration: underline; }
  button[role=switch] { min-height: 32px; }
  .note, .group { font-size: 12px; color: #ccc; line-height: 1.45; overflow-wrap: anywhere; white-space: normal; }
  .group { padding-top: 10px; border-top: 1px solid #484848; margin-top: 4px; }
  .warn { color: #ffd395; }
  @media (pointer: coarse) {
    .row, button, select, input[type=number] { min-height: 44px; }
  }
`

const checks: Record<CadenceCheck, string> = {
  blob: 'Unsupported pixels', edge: 'Exposed edges', stuck: 'Stuck details',
  torn: 'Torn outlines', carried: 'Shifted drawings', dragged: 'Reversed motion',
}

type Limit = 'edgeDepth' | 'heldPercent' | 'frameErrorPercent' | 'shotErrorPercent' | 'reversedPercent' | 'independentPercent'
type Props = { settings: Preferences, anime: boolean, status: () => string | undefined, update: (settings: Preferences) => void }

const Status = ({ read }: { read: Props['status'] }) => {
  const [text, setText] = useState(read)
  useEffect(() => {
    let previous = read()
    setText(previous)
    let request = 0
    const refresh = () => {
      const next = read()
      if (next !== previous) setText(previous = next)
      request = requestAnimationFrame(refresh)
    }
    request = requestAnimationFrame(refresh)
    return () => cancelAnimationFrame(request)
  }, [read])
  return text ? <output className="note">{text}</output> : null
}

/** The viewer can edit both profiles while the layer is off. A blank percentage restores that check's default. */
export const CadenceSettings = ({ settings, anime, status, update }: Props) => {
  const [hint, setHint] = useState(false)
  const [pinned, setPinned] = useState(false)
  const id = useId()
  const { preset, checks: limits } = settings
  const edit = (patch: CadenceChecks) => update({ ...settings, checks: { ...limits, ...patch } })
  const limit = (key: Limit, title: string, placeholder: string, disabled = false) => {
    const depth = key === 'edgeDepth'
    return (
      <label className="row">
        {title}
        <span className="pair">
          <input type="number" aria-label={title} min={depth ? 1 : 0} max={depth ? 32 : 100}
            step={depth ? 1 : 'any'} placeholder={placeholder} disabled={disabled}
            defaultValue={limits[key] ?? ''}
            onChange={({ currentTarget: field }) => {
              if (field.validity.valid) edit({ [key]: field.value ? field.valueAsNumber : undefined })
            }}
            onBlur={({ currentTarget: field }) => { field.value = String(limits[key] ?? '') }} />
          {depth ? 'px' : '%'}
        </span>
      </label>
    )
  }
  return (
    <section css={style} className="cadence" aria-label="Interpolation">
      <div className="row">
        <span className="pair">
          Anime
          <button className="info" type="button" aria-label="About Anime" aria-describedby={id} aria-expanded={hint || pinned}
            onMouseEnter={() => setHint(true)} onMouseLeave={() => setHint(false)}
            onFocus={() => setHint(true)} onBlur={() => { setPinned(false); setHint(false) }}
            onClick={() => { setPinned(!pinned); setHint(false) }}>
            <Info />
          </button>
        </span>
        <button type="button" role="switch" aria-label="Anime" aria-checked={anime}
          onClick={() => update({ ...settings, anime: !anime })}>
          {anime ? 'On' : 'Off'}<span className={anime ? 'switch on' : 'switch'} />
        </button>
      </div>
      <span id={id} className="note" role="tooltip" hidden={!hint && !pinned}>
        Anime on uses Cadence for camera movement and keeps the drawing timing. Off uses FlyHigh Engine for other video.
      </span>
      <div className="row">
        <span>{anime ? 'Cadence' : 'FlyHigh Engine'}</span>
        {settings.anime === undefined
          ? <span className="note">Automatic</span>
          : <button type="button" className="reset" onClick={() => update({ ...settings, anime: undefined })}>Use automatic</button>}
      </div>
      <Status read={status} />
      {anime && <>
        <label className="row">
          Interpolation
          <select aria-label="Interpolation" value={preset}
            onChange={(e) => update({ ...settings, preset: e.currentTarget.value as Preferences['preset'] })}>
            <option value="auto">Auto</option>
            <option value="strict">Strict</option>
            <option value="keep">Keep interpolation</option>
            <option value="original">Original</option>
            <option value="custom">Custom</option>
          </select>
        </label>
        {preset === 'keep' && <span className="note warn">Keeping flagged frames can show artifacts.</span>}
        {preset === 'custom' && <>
          <span className="group">Tolerances</span>
          {limit('frameErrorPercent', 'Frame error', 'Local', limits.blob === 'keep')}
          {limit('shotErrorPercent', 'Shot error', '1')}
          <span className="note">Error counts unsupported pixels in one frame or across a shot. A frame limit replaces the local patch check.</span>
          {limit('independentPercent', 'Independent motion', 'Auto')}
          <span className="note warn">Applies to new scans. Higher limits can move details that should stay still.</span>
          {limit('reversedPercent', 'Reversed motion limit', '10', limits.dragged === 'keep')}
          {limit('edgeDepth', 'Edge depth', '8', limits.edge === 'keep')}
          <label className="row">Check every reversal
            <input type="checkbox" disabled={!!limits.dragged && limits.dragged !== 'skip'} checked={!!limits.dragEverywhere}
              onChange={(e) => edit({ dragEverywhere: e.currentTarget.checked })} />
          </label>
          <label className="row">Fall back to original shot
            <input type="checkbox" checked={limits.fallback !== false} onChange={(e) => edit({ fallback: e.currentTarget.checked })} />
          </label>
          {limit('heldPercent', 'Held frames limit', '50', limits.fallback === false)}
          <span className="group">When a check fails</span>
          {(Object.keys(checks) as CadenceCheck[]).map((key) => (
            <label className="row" key={key}>
              {checks[key]}
              <select aria-label={checks[key]} value={limits[key] ?? 'skip'}
                onChange={(e) => edit({ [key]: e.currentTarget.value as CadenceAction })}>
                <option value="skip">Hold frame</option>
                <option value="shot">Skip shot</option>
                <option value="keep">Keep</option>
              </select>
            </label>
          ))}
          {Object.values(limits).includes('keep') && <span className="note warn">Keeping flagged frames can show artifacts.</span>}
          <button type="button" className="reset" onClick={() => update({ ...settings, checks: {}, preset: 'auto' })}>Reset Cadence checks</button>
        </>}
      </>}
    </section>
  )
}
