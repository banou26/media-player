/// <reference types="@emotion/react/types/css-prop" />
import type { RefObject } from 'react'
import type { SubtitlePage } from './subtitles'

import { useContext, useRef } from 'react'
import { css } from '@emotion/react'
import { ChevronLeft, ChevronRight, Settings } from 'lucide-react'

import { LayersContext } from './video-layer'
import { usePlayer } from '../player'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import { TooltipDisplay } from './tooltip-display'
import PlaybackSlider from './playback-slider'
import { ChaptersMenu } from './chapters'
import { DetailsPage } from './details'
import { MenuPage, MenuRow, MenuSwitch, pressable } from './menu'
import { PicturePage } from './picture'
import { ShortcutList } from './shortcut-list'
import { SleepTimerLeft, SleepTimerPage } from './sleep-timer'
import { SoundPresetsMenu } from './sound-presets'
import { SoundOutputMenu } from './sound-output'
import { TrackMenu, popoverStyle, useMenu } from './track-menu'
import { SubtitlePages, useSubtitlesOffered } from './subtitles'

const style = css`
/* Deliberately NOT a containing block. The menu anchors to the control bar instead, which is exactly
   as wide as the player box and can therefore be clamped to it. The outside-click check uses
   \`contains\` on the ref, which is DOM containment and needs no position, and the bar's other
   tooltips already resolve against the control bar with no positioned wrapper of their own. */
position: static;

.settings {
  /* the icon keeps its size, the pressable box grows around it */
  @media (pointer: coarse) {
    box-sizing: border-box;
    justify-content: center;

    min-width: 44px;
    min-height: 44px;
  }
}

${popoverStyle}

/* All of its rows where the player has the room: a menu that ends on a whole row looks complete. */
.popover.menu {
  max-height: calc(var(--mp-height, 100cqh) - 100% - 16px);
}

.popover .layer-controls {
  padding: 0;
  button {
    min-height: 36px;
    color: inherit;
    font: inherit;
    cursor: pointer;
    &:hover { background-color: rgba(255,255,255,.1); }
    &:focus-visible { outline: 2px solid white; outline-offset: -3px; }
    @media (pointer: coarse) { min-height: 44px; }
  }
  .layer-switch { flex: 1; justify-content: space-between; gap: 12px; padding: 8px 4px 8px 12px; }
  .layer-open { justify-content: center; width: 42px; border-left: 1px solid #555; }
}

.popover.layer-settings {
  width: 340px;
  scroll-padding-top: 52px;
  scroll-padding-bottom: 8px;
  button.back {
    position: sticky;
    top: 0;
    z-index: 3;
    width: 100%;
    box-sizing: border-box;
    background-color: #1c1c1c;
    border-bottom: 1px solid #4D4D4E;
    border-radius: 8px 8px 0 0;
    box-shadow: 0 -2px 0 #1c1c1c;
    cursor: pointer;
    font: inherit;
    color: white;
    padding: 10px 12px;
    flex-shrink: 0;
    &:not(.no-hover):hover {
      background-color: #323232;
      box-shadow: 0 -2px 0 #323232;
    }
    &:focus-visible { outline: 2px solid white; outline-offset: -3px; }
  }
}

.unavailable {
  opacity: 0.5;
}

/* a finger first means no keyboard, most likely. Where there is one, its ? key still opens the list */
@media (pointer: coarse) {
  .popover > .keyboard-shortcuts { display: none; }
}

/* a device can have a name of any length */
.sound-output {
  gap: 8px;
  > div:first-of-type, svg {
    flex-shrink: 0;
  }
  > div:last-of-type {
    min-width: 0;
  }
  .secondary {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.playback-rate {
  .slider {
    width: 100%;
  }
  .options {
    display: grid;
    grid-template-columns: 1fr 1fr 1fr 1fr;
    align-items: center;

    padding: 8px 12px;
    /* four presets across a 180px popover leave targets 34px wide, so a finger gets two rows of two
       until the popover is wide enough for the row of four */
    @media (pointer: coarse) {
      grid-template-columns: 1fr 1fr;
    }
    @media (pointer: coarse) and (min-width: 768px) {
      grid-template-columns: 1fr 1fr 1fr 1fr;
    }

    > div {
      display: flex;
      align-items: center;
      border-radius: 4px;

      padding: 8px 6px;
      height: 100%;
      @media (pointer: coarse) {
        box-sizing: border-box;
        min-height: 44px;
      }

      cursor: pointer;
      :hover {
        background-color: rgba(255,255,255,.1);
      }
    }
  }
}

`

const SPEEDS = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4]

type Page = 'settings' | 'speed' | 'audio' | SubtitlePage | 'quality' | 'chapters' | 'sleep' | 'layer' | 'sound' | 'output'
  | 'picture' | 'shortcuts' | 'details'

export const SettingsAction = ({ toggleShortcutList }: {
  /** Set to what the control bar calls for the `?` key. */
  toggleShortcutList: RefObject<(focused: HTMLElement | undefined) => void>
}) => {
  const player = usePlayer()
  const { format, number } = useLabels()
  const playbackRate = usePlayer((state) => state.playbackRate)
  const audioTracks = usePlayer((state) => state.audioTracks)
  const selectedAudioTrack = usePlayer((state) => state.selectedAudioTrack)
  const selectAudioTrack = usePlayer((state) => state.selectAudioTrack)
  const subtitlesOffered = useSubtitlesOffered()
  const pickSubtitleFiles = usePlayer((state) => state.pickSubtitleFiles)
  const subtitleFileAccept = usePlayer((state) => state.subtitleFileAccept) || '.srt,.vtt,.ass,.ssa,.sup'
  const subtitleFileRef = useRef<HTMLInputElement>(null)
  const quality = usePlayer((state) => state.quality)
  const chapters = usePlayer((state) => state.chapters)
  const bookmarks = usePlayer((state) => state.bookmarks)
  const isLive = usePlayer((state) => state.isLive)
  const { layers, ask } = useContext(LayersContext)
  const volumeNormalizer = usePlayer((state) => state.volumeNormalizer)
  const soundPresets = usePlayer((state) => state.soundPresets)
  const soundOutput = usePlayer((state) => state.soundOutput)
  const autoplayNext = usePlayer((state) => state.autoplayNext)
  const sleepTimer = usePlayer((state) => state.sleepTimer)
  const ambientMode = usePlayer((state) => state.ambientMode)
  const picture = usePlayer((state) => state.picture)
  const details = usePlayer((state) => state.details)

  const menu = useMenu<Page>('settings', 'output')
  const { open, toggle, togglePage, page, go, back, containerRef, pending, failed, runSelect } = menu
  toggleShortcutList.current = (focused) => togglePage('shortcuts', focused)

  const setPlaybackRate = (rate: number) => {
    player.setPlaybackRate(rate)
    back()
  }

  // the audio menu offers no way off, so there is no undefined case to answer for
  const chooseAudio = (id: string | number | undefined) => {
    if (id === undefined) return
    runSelect(id, () => selectAudioTrack(id))
  }

  const chooseQuality = (id: string | number | undefined) => {
    if (!quality) return
    runSelect(id ?? null, () => quality.select(id === undefined ? null : String(id)))
  }
  const qualityRows = quality ? quality.options.length + (quality.offLabel ? 1 : 0) : 0
  const qualityLabel = quality?.selectedId == null
    ? quality?.offLabel
    : quality.options.find(({ id }) => id === quality.selectedId)?.label

  return (
    <div css={style} ref={containerRef} onPointerEnter={ask} onFocus={ask}>
      <TooltipDisplay
        id='settings'
        disabled={open}
        text={
          <button
            className='settings'
            type='button'
            onClick={toggle}
            aria-label={format(LABELS.settings)}
            aria-expanded={open}
          >
            <Settings />
          </button>
        }
        toolTipText={<span>{format(LABELS.settings)}</span>}
      />
      {pickSubtitleFiles ? (
        <input
          ref={subtitleFileRef}
          type='file'
          className='subtitle-file-input'
          accept={subtitleFileAccept}
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? [])
            event.currentTarget.value = ''
            if (!files.length) return
            pickSubtitleFiles(files)
            menu.leave()
          }}
        />
      ) : null}
      {open && page === 'settings' ? (
        <div className='popover menu'>
          {/*
            A row is offered only where there is more than one thing behind it to choose between,
            so audio needs two tracks.

            Autoplay comes first: a host's next episode card sits over the lower right of the picture, where
            the menu's last rows are.
          */}
          {autoplayNext
            ? <MenuSwitch label={format(LABELS.autoplayNext)} on={autoplayNext.enabled} onChange={autoplayNext.setEnabled} />
            : null}
          {audioTracks.length > 1
            ? <MenuRow label={format(LABELS.audio)} opens onPress={() => go('audio')} />
            : null}
          {subtitlesOffered
            ? <MenuRow label={format(LABELS.subtitles)} opens onPress={() => go('subtitles')} />
            : pickSubtitleFiles ? (
              <div
                role='button'
                tabIndex={0}
                className='add-subtitle-file'
                {...pressable(() => subtitleFileRef.current?.click())}
              >
                <div>{format(LABELS.addSubtitleFile)}</div>
              </div>
            ) : null}
          {qualityRows > 1
            ? <MenuRow label={format(LABELS.quality)} value={qualityLabel} opens onPress={() => go('quality')} />
            : null}
          {!isLive && (chapters.length > 0 || bookmarks)
            ? <MenuRow label={format(LABELS.chapters)} opens onPress={() => go('chapters')} />
            : null}
          <MenuRow
            label={format(LABELS.playbackSpeed)}
            value={playbackRate === 1
              ? format(LABELS.defaultSpeed)
              : number(playbackRate, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            opens
            onPress={() => go('speed')}
          />
          {sleepTimer ? (
            <MenuRow
              label={format(LABELS.sleepTimer)}
              value={sleepTimer.value && <SleepTimerLeft value={sleepTimer.value} />}
              opens
              onPress={() => go('sleep')}
            />
          ) : null}
          {picture ? <MenuRow label={format(LABELS.picture)} opens onPress={() => go('picture')} /> : null}
          {layers.map((layer) => layer.settings ? (
            <div key={layer.label} className='layer-controls no-hover' onKeyDown={(event) => event.stopPropagation()}>
              <button
                type='button'
                role='switch'
                className='layer-switch'
                aria-label={layer.label}
                aria-checked={layer.enabled}
                disabled={!layer.available}
                onClick={layer.toggle}
              >
                {layer.label}
                {layer.available
                  ? <span className={layer.enabled ? 'switch on' : 'switch'} />
                  : <span className='secondary'>{format(LABELS.unavailable)}</span>}
              </button>
              <button type='button' className='layer-open' aria-label={layer.label + ' ' + format(LABELS.settings)} onClick={() => go('layer')}>
                <ChevronRight />
              </button>
            </div>
          ) : <MenuSwitch key={layer.label} label={layer.label} on={layer.enabled} available={layer.available} onChange={layer.toggle} />)}
          {volumeNormalizer ? (
            <MenuSwitch
              label={format(LABELS.normalizeVolume)}
              on={volumeNormalizer.enabled}
              available={volumeNormalizer.available}
              onChange={volumeNormalizer.setEnabled}
            />
          ) : null}
          {soundPresets ? (
            <MenuRow
              label={format(LABELS.sound)}
              value={soundPresets.chosen && format(LABELS[soundPresets.chosen])}
              opens
              onPress={() => go('sound')}
            />
          ) : null}
          {soundOutput ? (
            <MenuRow
              label={format(LABELS.soundOutput)}
              value={soundOutput.chosen?.label}
              className='sound-output'
              opens
              onPress={() => {
                go('output')
                void soundOutput.find()
              }}
            />
          ) : null}
          {ambientMode
            ? <MenuSwitch label={format(LABELS.ambientMode)} on={ambientMode.enabled} onChange={ambientMode.setEnabled} />
            : null}
          <MenuRow className='keyboard-shortcuts' label={format(LABELS.keyboardShortcuts)} opens onPress={() => go('shortcuts')} />
          {details ? <MenuRow label={format(LABELS.details)} opens onPress={() => go('details')} /> : null}
        </div>
      ) : null}
      {open && page === 'layer' ? layers.filter((layer) => layer.settings).map((layer) => (
        <div key={layer.label} className='popover layer-settings' onKeyDown={(event) => event.stopPropagation()}>
          <button type='button' className='back' onClick={back}>
            <ChevronLeft />
            <span>{layer.label}</span>
          </button>
          {layer.settings}
        </div>
      )) : null}
      {open && page === 'speed' ? (
        <MenuPage title={format(LABELS.playbackSpeed)} className='playback-rate' onBack={back}>
          <div className='slider no-hover'>
            <PlaybackSlider />
          </div>
          <div className='options no-hover'>
            {SPEEDS.map((rate) => (
              <div key={rate} role='button' {...pressable(() => setPlaybackRate(rate))}>
                {format(LABELS.speed, { rate: number(rate) })}
              </div>
            ))}
          </div>
        </MenuPage>
      ) : null}
      {open && page === 'picture' && picture ? <PicturePage picture={picture} onBack={back} /> : null}
      {open && page === 'audio' ? (
        <TrackMenu
          title={format(LABELS.audio)}
          tracks={audioTracks}
          selected={selectedAudioTrack}
          onSelect={chooseAudio}
          onBack={back}
          pending={pending}
          failed={failed}
        />
      ) : null}
      {open ? <SubtitlePages menu={menu} onBack={back} onPickFiles={pickSubtitleFiles ? () => subtitleFileRef.current?.click() : undefined} /> : null}
      {open && page === 'quality' && quality ? (
        <TrackMenu
          title={format(LABELS.quality)}
          tracks={quality.options}
          selected={quality.selectedId ?? undefined}
          onSelect={chooseQuality}
          onBack={back}
          offLabel={quality.offLabel}
          pending={pending}
          failed={failed}
        />
      ) : null}
      {open && page === 'chapters' ? <ChaptersMenu onBack={back} /> : null}
      {open && page === 'sleep' && sleepTimer ? <SleepTimerPage timer={sleepTimer} onBack={back} /> : null}
      {open && page === 'shortcuts' ? <ShortcutList onBack={back} /> : null}
      {open && page === 'sound' ? <SoundPresetsMenu onBack={back} /> : null}
      {open && page === 'output'
        ? <SoundOutputMenu onBack={back} pending={pending} failed={failed} runSelect={runSelect} />
        : null}
      {open && page === 'details' && details ? <DetailsPage details={details} onBack={back} /> : null}
    </div>
  )
}

export default SettingsAction
