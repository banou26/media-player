/// <reference types="@emotion/react/types/css-prop" />
import type { CadenceAction, CadenceCheck, CadenceChecks, CadenceDecision } from '@banou/cadence'
import type { Preferences } from './preferences'

import { CADENCE_BUFFER_MS, CADENCE_MOTION_BLURS, CADENCE_PICTURE_RATES } from '@banou/cadence'
import { css } from '@emotion/react'
import { ChevronDown, ChevronRight, Info } from 'lucide-react'
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { LABELS } from '../labels'
import { useLabels } from '../react/labels'
import { usePlayerWindow } from '../react/player-window'
import { TooltipLayerContext } from '../react/tooltip-layer'
import { clampBufferMs, defaultMotionBlur, defaultPictureRate, estimateCadenceBuffer, resolveBufferMs } from './preferences'

const style = css`
  &.cadence {
    display: grid;
    gap: 4px;
    padding: 6px 12px 12px;
    box-sizing: border-box;
    color-scheme: dark;
    font-size: 13px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-padding-block: 4px;
    min-width: 0;
  }
  .row, .pair { display: flex; gap: 6px; align-items: center; }
  .row { justify-content: space-between; min-height: 36px; }
  .motion { white-space: normal; overflow-wrap: anywhere; }
  .motion select { width: min(144px, 56%); flex-shrink: 0; font-variant-numeric: tabular-nums; }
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
  button.info { padding: 6px; display: inline-flex; align-items: center; justify-content: center; }
  &.cadence .row button.info svg { width: 16px; height: 16px; flex-shrink: 0; }
  button.reset { padding: 6px 0; font-size: 12px; text-decoration: underline; justify-self: start; }
  button.reset:disabled { opacity: 0.45; cursor: default; text-decoration: none; }
  button[role=switch] { min-height: 32px; }
  .advanced {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid #484848;
    margin-top: 4px;
    min-width: 0;
  }
  button.disclosure {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    box-sizing: border-box;
    min-height: 36px;
    padding: 4px 2px;
    background: none;
    border: none;
    text-align: start;
  }
  &.cadence .advanced button.disclosure:hover { background: rgba(255, 255, 255, 0.08); }
  &.cadence .advanced button.disclosure svg { width: 16px; height: 16px; flex-shrink: 0; }
  .advanced-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0; }
  input[type=range].buffer-slider {
    width: 100%;
    min-width: 0;
    margin: 2px 0;
    accent-color: white;
    cursor: pointer;
    box-sizing: border-box;
  }
  .note, .group { font-size: 12px; color: #ccc; line-height: 1.45; overflow-wrap: anywhere; white-space: normal; }
  .buffer-estimate { text-wrap: balance; }
  .nowrap { white-space: nowrap; }
  .group { padding-top: 10px; border-top: 1px solid #484848; margin-top: 4px; }
  .warn { color: #ffd395; }
  .timeline { display: grid; gap: 4px; margin: 2px 0 4px; }
  .timeline-bar { position: relative; height: 18px; border-radius: 4px; background: #24282b; overflow: hidden; }
  .timeline-bar::after { position: absolute; left: 33.3333%; top: 0; bottom: 0; width: 2px; background: #fff; content: ''; z-index: 1; }
  .timeline-bar i { position: absolute; inset-block: 2px; border-radius: 2px; background: #676f72; box-shadow: inset -1px 0 #171a1a; }
  .timeline-bar i.approved { background: #c1f38d; }
  .timeline-scale { position: relative; display: flex; justify-content: space-between; font-size: 11px; color: #b5bcba; font-variant-numeric: tabular-nums; line-height: 1.2; }
  .timeline-scale .now { position: absolute; left: 33.3333%; transform: translateX(-50%); color: #f4f8f3; font-weight: 500; }
  .timeline-legend { display: flex; gap: 12px; align-items: center; font-size: 11px; color: #ccc; }
  .legend-item { display: inline-flex; align-items: center; gap: 5px; }
  .swatch { display: inline-block; width: 10px; height: 6px; border-radius: 2px; background: #676f72; }
  .swatch.approved { background: #c1f38d; }
  @media (pointer: coarse) {
    .row, button, select, input[type=number], input[type=range] { min-height: 44px; }
  }
`

const tipStyle = (inLayer: boolean) => css`
  position: ${inLayer ? 'absolute' : 'fixed'};
  top: 0;
  left: 0;
  z-index: 6;
  pointer-events: none;
  box-sizing: border-box;
  width: max-content;
  max-width: ${inLayer ? 'min(260px, calc(100% - 16px))' : 'min(260px, calc(100vw - 16px))'};
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(24, 24, 24, 0.96);
  color: #f1f4f0;
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  font-size: 12px;
  line-height: 1.45;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
`

const checks: Record<CadenceCheck, string> = {
  blob: 'Unsupported pixels', edge: 'Exposed edges', stuck: 'Stuck details',
  torn: 'Torn outlines', carried: 'Shifted drawings', dragged: 'Reversed motion',
}

const ANIME_INFO_TEXT = 'Anime on uses Cadence for camera movement and keeps the drawing timing. Off uses FlyHigh Engine for other video.'
const TIMELINE_PAST = 15
const TIMELINE_SPAN = 45

type Limit = 'edgeDepth' | 'heldPercent' | 'frameErrorPercent' | 'shotErrorPercent' | 'reversedPercent' | 'independentPercent'
export type TimelineSnapshot = { time: number, decisions: readonly CadenceDecision[], slowHevc?: boolean }
type Props = {
  settings: Preferences
  anime: boolean
  chooseProfile?: boolean
  motionSupported: boolean
  status: () => string | undefined
  timeline?: () => TimelineSnapshot
  update: (settings: Preferences) => void
}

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

const readVisible = (read?: () => TimelineSnapshot) => {
  if (!read) return { left: -TIMELINE_PAST, scenes: [] as CadenceDecision[], signature: 'empty' }
  const { time, decisions, slowHevc } = read()
  const left = time - TIMELINE_PAST
  const right = left + TIMELINE_SPAN
  const scenes = decisions.filter((s) => s.end > left && s.start < right)
  const signature = `${Math.round(time * 20)}:${!!slowHevc}:${scenes.map((s) => `${s.start}:${s.end}:${s.converted ? 1 : 0}`).join('|')}`
  return { left, scenes, signature, slowHevc }
}

const SceneTimeline = ({ read, revision }: { read?: () => TimelineSnapshot, revision: string }) => {
  const [view, setView] = useState(() => readVisible(read))
  const sigRef = useRef(view.signature)
  useEffect(() => {
    const refresh = () => {
      const next = readVisible(read)
      if (next.signature !== sigRef.current) {
        sigRef.current = next.signature
        setView(next)
      }
    }
    refresh()
    const timer = setInterval(refresh, 150)
    return () => clearInterval(timer)
  }, [read, revision])

  return (
    <div className="timeline" role="region" aria-label="Scene timeline">
      {view.slowHevc && <span className="note warn">
        The browser can't pass on the exact HEVC pictures from the graphics card, so Cadence decodes them on the processor, which is slow.
        Switching to an H.264 version works better.
      </span>}
      <div className="timeline-bar" aria-hidden="true">
        {view.scenes.map((s) => (
          <i
            key={`${s.start}-${s.end}`}
            className={s.converted ? 'approved' : undefined}
            data-scene={s.converted ? 'interpolated' : 'original'}
            style={{
              left: `${((s.start - view.left) / TIMELINE_SPAN) * 100}%`,
              width: `${((s.end - s.start) / TIMELINE_SPAN) * 100}%`,
            }}
          />
        ))}
      </div>
      <div className="timeline-scale">
        <span>-15s</span>
        <span className="now">Now</span>
        <span>+30s</span>
      </div>
      <div className="timeline-legend">
        <span className="legend-item"><i className="swatch approved" aria-hidden="true" />Interpolated</span>
        <span className="legend-item"><i className="swatch" aria-hidden="true" />Original</span>
      </div>
    </div>
  )
}

const placePopover = (
  anchor: DOMRect,
  bounds: { left: number, top: number, width: number, height: number },
  tip: DOMRect,
  pointer: { x: number, y: number } | null,
) => {
  const padX = Math.max(0, Math.min(8, (bounds.width - tip.width) / 2))
  const padY = Math.max(0, Math.min(8, (bounds.height - tip.height) / 2))
  const maxX = Math.max(padX, bounds.width - tip.width - padX)
  const maxY = Math.max(padY, bounds.height - tip.height - padY)

  const focusX = pointer ? pointer.x - bounds.left : anchor.left - bounds.left + anchor.width / 2
  const topY = pointer ? (pointer.y - bounds.top) - 12 - tip.height : (anchor.top - bounds.top) - 8 - tip.height
  const bottomY = pointer ? (pointer.y - bounds.top) + 14 : (anchor.bottom - bounds.top) + 8

  let y: number
  if (topY >= padY) y = topY
  else if (bottomY + tip.height <= bounds.height - padY) y = bottomY
  else y = Math.abs(topY - padY) <= Math.abs(bottomY + tip.height - (bounds.height - padY)) ? topY : bottomY

  return {
    x: Math.round(Math.min(Math.max(focusX - tip.width / 2, padX), maxX)),
    y: Math.round(Math.min(Math.max(y, padY), maxY)),
  }
}

const AnimeInfoTip = () => {
  const id = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const pointerRef = useRef<{ x: number, y: number } | null>(null)
  const touchDownRef = useRef(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [pinned, setPinned] = useState(false)

  const tooltipLayer = useContext(TooltipLayerContext)
  const view = usePlayerWindow()
  const shown = hovered || focused || pinned
  const host = tooltipLayer ?? buttonRef.current?.ownerDocument.body ?? null

  const syncPosition = useCallback(() => {
    const buttonEl = buttonRef.current
    const tipEl = tipRef.current
    if (!buttonEl || !tipEl) return
    const bounds = tooltipLayer
      ? tooltipLayer.getBoundingClientRect()
      : { left: 0, top: 0, width: view.innerWidth, height: view.innerHeight }
    const { x, y } = placePopover(
      buttonEl.getBoundingClientRect(),
      bounds,
      tipEl.getBoundingClientRect(),
      pointerRef.current,
    )
    tipEl.style.left = `${x}px`
    tipEl.style.top = `${y}px`
  }, [tooltipLayer, view])

  const closeAll = useCallback(() => {
    setHovered(false)
    setFocused(false)
    setPinned(false)
  }, [])

  useLayoutEffect(() => {
    if (!shown) return
    syncPosition()
    const doc = view.document
    const events = ['fullscreenchange', 'webkitfullscreenchange'] as const
    view.addEventListener('resize', syncPosition)
    doc.addEventListener('scroll', syncPosition, true)
    for (const type of events) doc.addEventListener(type, syncPosition)
    return () => {
      view.removeEventListener('resize', syncPosition)
      doc.removeEventListener('scroll', syncPosition, true)
      for (const type of events) doc.removeEventListener(type, syncPosition)
    }
  }, [shown, syncPosition, view])

  useEffect(() => {
    if (!shown) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeAll()
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (buttonRef.current && target && !buttonRef.current.contains(target)) closeAll()
    }
    view.addEventListener('keydown', onKeyDown, true)
    view.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      view.removeEventListener('keydown', onKeyDown, true)
      view.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [shown, closeAll, view])

  return (
    <>
      <button
        ref={buttonRef}
        className="info"
        type="button"
        aria-label="About Anime"
        aria-describedby={shown ? id : undefined}
        aria-expanded={shown}
        onPointerDown={(e) => {
          touchDownRef.current = e.pointerType === 'touch'
          if (e.pointerType === 'touch' && (e.clientX || e.clientY)) {
            pointerRef.current = { x: e.clientX, y: e.clientY }
          }
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'touch') return
          if (e.clientX || e.clientY) pointerRef.current = { x: e.clientX, y: e.clientY }
          setHovered(true)
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'touch' || !hovered) return
          if (e.clientX || e.clientY) {
            pointerRef.current = { x: e.clientX, y: e.clientY }
            syncPosition()
          }
        }}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') setHovered(false)
        }}
        onFocus={() => {
          if (touchDownRef.current) return
          if (!hovered) pointerRef.current = null
          setFocused(true)
        }}
        onBlur={() => {
          touchDownRef.current = false
          setFocused(false)
          setPinned(false)
        }}
        onClick={() => {
          touchDownRef.current = false
          if (pinned) closeAll()
          else setPinned(true)
        }}
      >
        <Info />
      </button>
      {shown && host && createPortal(
        <div
          ref={tipRef}
          id={id}
          role="tooltip"
          className="cadence-info-popover"
          data-cadence-anime-tip=""
          css={tipStyle(!!tooltipLayer)}
        >
          {ANIME_INFO_TEXT}
        </div>,
        host,
      )}
    </>
  )
}

/** The viewer can edit both profiles while the layer is off. A blank percentage restores that check's default. */
export const CadenceSettings = ({ settings, anime, chooseProfile = true, motionSupported, status, timeline, update }: Props) => {
  const { format } = useLabels()
  const { preset, checks: limits } = settings
  const pictureRate = motionSupported ? settings.pictureRate ?? defaultPictureRate : defaultPictureRate
  const motionBlur = settings.motionBlur ?? defaultMotionBlur
  const blurLabels = { off: format(LABELS.off), light: format(LABELS.lightBlur), sphinx30: 'Sphinx 30 ms' }
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const advancedId = useId()
  const bufferInputId = useId()
  const bufferMs = resolveBufferMs(settings)
  const [bufferDraft, setBufferDraft] = useState(() => String(bufferMs))
  useEffect(() => { setBufferDraft(String(bufferMs)) }, [bufferMs])
  const estimate = estimateCadenceBuffer(bufferMs, pictureRate)
  const commitBuffer = (next: number) => {
    const clamped = clampBufferMs(next)
    const stored = clamped === CADENCE_BUFFER_MS.default ? undefined : clamped
    setBufferDraft(String(clamped))
    if (stored !== settings.bufferMs) update({ ...settings, bufferMs: stored })
  }
  const commitBufferDraft = () => {
    const trimmed = bufferDraft.trim()
    if (!trimmed) {
      setBufferDraft(String(bufferMs))
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      setBufferDraft(String(bufferMs))
      return
    }
    commitBuffer(parsed)
  }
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
  const revision = `${preset}:${JSON.stringify(limits)}`

  return (
    <section css={style} className="cadence" aria-label="Interpolation">
      {chooseProfile && <>
        <div className="row">
          <span className="pair">
            Anime
            <AnimeInfoTip />
          </span>
          <button type="button" role="switch" aria-label="Anime" aria-checked={anime}
            onClick={() => update({ ...settings, anime: !anime })}>
            {anime ? 'On' : 'Off'}<span className={anime ? 'switch on' : 'switch'} />
          </button>
        </div>
        <div className="row">
          <span>{anime ? 'Cadence' : 'FlyHigh Engine'}</span>
          {settings.anime === undefined
            ? <span className="note">Automatic</span>
            : <button type="button" className="reset" onClick={() => update({ ...settings, anime: undefined })}>Use automatic</button>}
        </div>
      </>}
      <Status read={status} />
      {anime && <>
        <SceneTimeline read={timeline} revision={revision} />
        <label className="row motion">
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
        {preset === 'keep' && <span className="note warn">Keeping flagged frames can show artifacts and move independent drawings.</span>}
        {motionSupported && <>
          <label className="row motion">
            {format(LABELS.frameRate)}
            <select aria-label={format(LABELS.frameRate)} value={pictureRate}
              onChange={({ currentTarget }) => {
                const rate = CADENCE_PICTURE_RATES.find(value => value === Number(currentTarget.value))
                update({ ...settings, pictureRate: rate === defaultPictureRate ? undefined : rate })
              }}>
              {CADENCE_PICTURE_RATES.map(rate => <option key={rate} value={rate}>{`${rate} fps`}</option>)}
            </select>
          </label>
          <label className="row motion">
            {format(LABELS.motionBlur)}
            <select aria-label={format(LABELS.motionBlur)} value={motionBlur}
              onChange={({ currentTarget }) => {
                const blur = CADENCE_MOTION_BLURS.find(value => value === currentTarget.value)
                update({ ...settings, motionBlur: blur === defaultMotionBlur ? undefined : blur })
              }}>
              {CADENCE_MOTION_BLURS.map(blur => <option key={blur} value={blur}>{blurLabels[blur]}</option>)}
            </select>
          </label>
        </>}
        {preset === 'custom' && <>
          <span className="group">Tolerances</span>
          {limit('frameErrorPercent', 'Frame error', 'Local', limits.blob === 'keep')}
          {limit('shotErrorPercent', 'Shot error', '1')}
          <span className="note">Error counts unsupported pixels in one frame or across a shot. A frame limit replaces the local patch check.</span>
          {limit('independentPercent', 'Independent motion', 'Auto')}
          <span className="note warn">Higher limits can move drawings that should stay still.</span>
          {limit('reversedPercent', 'Reversed motion limit', '10', limits.dragged === 'keep')}
          {limit('edgeDepth', 'Edge depth', '16', limits.edge === 'keep')}
          <label className="row">Check every reversal
            <input type="checkbox" disabled={!!limits.dragged && limits.dragged !== 'skip'} checked={limits.dragEverywhere ?? true}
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
        <div className="advanced">
          <button
            type="button"
            className="disclosure"
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <span>Advanced</span>
            {advancedOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          </button>
          {advancedOpen && (
            <div id={advancedId} className="advanced-panel">
              <label className="row" htmlFor={bufferInputId}>
                Playback buffer
                <span className="pair">
                  <input
                    id={bufferInputId}
                    type="number"
                    inputMode="numeric"
                    aria-label="Playback buffer in milliseconds"
                    min={CADENCE_BUFFER_MS.min}
                    max={CADENCE_BUFFER_MS.max}
                    step={1}
                    value={bufferDraft}
                    onChange={(e) => {
                      const raw = e.currentTarget.value
                      setBufferDraft(raw)
                      if (raw.trim() === '') return
                      const parsed = Number(raw)
                      if (
                        Number.isInteger(parsed)
                        && parsed >= CADENCE_BUFFER_MS.min
                        && parsed <= CADENCE_BUFFER_MS.max
                      ) {
                        const stored = parsed === CADENCE_BUFFER_MS.default ? undefined : parsed
                        if (stored !== settings.bufferMs) update({ ...settings, bufferMs: stored })
                      }
                    }}
                    onBlur={commitBufferDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        commitBufferDraft()
                      }
                    }}
                  />
                  ms
                </span>
              </label>
              <input
                type="range"
                className="buffer-slider"
                aria-label="Playback buffer"
                aria-valuetext={`${bufferMs} ms`}
                min={CADENCE_BUFFER_MS.min}
                max={CADENCE_BUFFER_MS.max}
                step={50}
                value={bufferMs}
                onChange={(e) => commitBuffer(e.currentTarget.valueAsNumber)}
              />
              <span className="note buffer-estimate" data-cadence-buffer-estimate="">
                {`About ${estimate.frames} frames ahead at `}
                <span className="nowrap">{`${pictureRate} fps`}</span>
                {' · '}
                <span className="nowrap">{`${estimate.mib} MiB at 1080p (1×)`}</span>
              </span>
              <button
                type="button"
                className="reset"
                data-cadence-buffer-reset=""
                disabled={bufferMs === CADENCE_BUFFER_MS.default}
                onClick={() => commitBuffer(CADENCE_BUFFER_MS.default)}
              >
                Reset playback buffer
              </button>
            </div>
          )}
        </div>
      </>}
    </section>
  )
}
