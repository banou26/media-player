/// <reference types="@emotion/react/types/css-prop" />
import type { RefObject } from 'react'
import type { PlayerMedia } from '../media'
import type { EpisodeNavigation, HostFullscreen, SourceSwitch } from '../video-player'

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { css } from '@emotion/react'
import { Cast, Layers, ListVideo, Maximize, Minimize, Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react'

import { formatMediaTime } from '../../utils/time'
import { fonts } from '../../utils/fonts'
import { jumpTo, usePlayer, togglePlayerPlayback } from '../player'
import { usePlayerWindow } from '../player-window'
import { useWheel } from '../hooks/use-wheel'
import { findShortcutForKey, keyOf, stepVolume } from '../shortcuts'
import { useLabels } from '../labels'
import { LABELS } from '../../labels'
import {
  atLiveEdge,
  formatLiveOffset,
  resolveMediaSeekWindow,
  safeLiveEdge,
  seekWindowFromRanges,
} from '../../utils/seek-window'
import { TooltipDisplay } from './tooltip-display'
import { ProgressBar } from './progress-bar'
import pictureInPicture from '../../assets/picture-in-picture.svg'
import { CastConnected, SubtitlesInPicture, SubtitlesOutsidePicture } from './icons'
import ErrorsAction from './errors'
import SettingsAction from './settings'
import SubtitlesAction from './subtitles'
import colors from '../../utils/colors'
import Sound from './sound'

// Whether the click let through took focus into the host's frame is asked, not heard: nested in
// another page (stub's embed), this window never had focus, and the click fired neither a blur nor a
// focusin here (Chrome 153, 2026-09-26). So while armed, and for a second after, it is polled.
const REFOCUS_POLL = 50
const REFOCUS_AFTER = 1_000

const style = css`
  position: absolute;
  bottom: 0;
  width: 100%;

  background: linear-gradient(0deg, rgba(0,0,0,0.6) 0%, rgba(0,0,0,0.45) 20%, rgba(0,0,0,0.3) 40%, rgba(0,0,0,0.15) 70%, transparent 100%);
  transition: opacity 0.1s cubic-bezier(.4,0,1,1);

  .actions {
    display: flex;
    align-items: center;
    /* a second row in a player too narrow for one, rather than buttons outside the picture */
    flex-wrap: wrap;
    @media (pointer: coarse) and (max-width: 430px) {
      &:has(.next, .previous) > :is(.left, .right) {
        display: flex;
        flex-wrap: wrap;
        flex-basis: 100%;
        justify-content: space-evenly;
      }
    }
    /* as far from the sides as the ends of the seek bar, where a phone has the room */
    @media (pointer: coarse) and (max-width: 480px) {
      &::before, &::after {
        content: '';
        flex: 1 0 0;
        max-width: 17px;
      }
    }

    /* repeated per breakpoint: nested at-rules are hoisted after the rule, so a shorthand inside a
       media query would override a longhand above it and silently drop the safe-area inset */
    padding: 6px calc(6px + env(safe-area-inset-right, 0px)) calc(6px + env(safe-area-inset-bottom, 0px)) calc(6px + env(safe-area-inset-left, 0px));
    @media (min-width: 481px) {
      padding: 6px calc(12px + env(safe-area-inset-right, 0px)) calc(6px + env(safe-area-inset-bottom, 0px)) calc(12px + env(safe-area-inset-left, 0px));
    }
    @media (min-width: 768px) {
      padding: 8px calc(16px + env(safe-area-inset-right, 0px)) calc(8px + env(safe-area-inset-bottom, 0px)) calc(16px + env(safe-area-inset-left, 0px));
    }
    @media (min-width: 2560px) {
      padding: 8px calc(24px + env(safe-area-inset-right, 0px)) calc(8px + env(safe-area-inset-bottom, 0px)) calc(24px + env(safe-area-inset-left, 0px));
    }

    .left, .right {
      display: flex;
      align-items: center;

      button {
        display: flex;
        align-items: center;

        outline: none;
        border: none;
        background: none;

        svg {
          width: 18px;
          height: 18px;
          @media (min-width: 768px) {
            width: 24px;
            height: 24px;
          }
          @media (min-width: 2560px) {
            width: 28px;
            height: 28px;
          }
        }

        svg {
          stroke: #fff;
        }

        /* Reads as unavailable rather than absent, so the bar does not reflow when tracks land. */
        &:disabled {
          cursor: default;
          opacity: .4;
        }
      }

      .play, .previous, .next, .sound, .go-live, .time, .errors, .source-switch, .episodes, .subtitles, .settings, .remote-playback, .picture-in-picture, .full-screen {
        display: flex;
        align-items: center;

        height: 100%;

        border-radius: 4px;
        user-select: none;

        padding: 8px 4px;
        @media (min-width: 481px) {
          padding: 8px;
        }
        @media (min-width: 768px) {
          padding: 8px 12px;
        }
        @media (min-width: 2560px) {
          padding: 8px 12px;
        }
      }

      .play, .previous, .next, .go-live, .sound, .errors, .source-switch, .episodes, .subtitles, .settings, .remote-playback, .picture-in-picture, .full-screen {
        cursor: pointer;

        /* .armed is the hover of a control letting its click through, which takes no pointer events
           of its own and so is never :hover */
        :hover, &:focus-visible, &.armed {
          background-color: ${colors.hover};
        }
        &:focus-visible {
          outline: 2px solid #fff;
          outline-offset: -3px;
        }

        /* the hit area grows, the icon does not, keyed on the pointer because a narrow desktop
           window still has a mouse */
        @media (pointer: coarse) {
          /* border-box explicitly, since a consumer reset cannot be assumed */
          box-sizing: border-box;
          min-width: 32px;
          min-height: 44px;
          justify-content: center;
          @media (min-width: 481px) {
            min-width: 44px;
          }
        }
      }
    }

    .left {
      display: contents;

      .time {
        ${fonts.bMedium.regular}
        text-shadow: 0 0 4px rgba(0, 0, 0, 1);
        white-space: nowrap;
      }

      .go-live {
        gap: 6px;
        color: #fff;
        ${fonts.bMedium.regular}
        text-shadow: 0 0 4px rgba(0, 0, 0, 1);
        white-space: nowrap;

        &:disabled {
          cursor: default;
          opacity: 1;
          &:hover {
            background-color: transparent;
          }
        }

        .live-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background-color: rgba(255, 255, 255, 0.45);
          flex-shrink: 0;
        }

        &[data-live-state='live'] .live-dot {
          background-color: #f03;
        }
      }
    }
    .right {
      margin-inline-start: auto;

      .remote-playback[data-state='connecting'] svg {
        opacity: 0.65;
      }

      .picture-in-picture {
        img {
          width: 22px;
          height: 22px;
          @media (min-width: 768px) {
            width: 28px;
            height: 28px;
          }
          @media (min-width: 2560px) {
            width: 32px;
            height: 32px;
          }
        }
      }
    }
  }
`

export const ControlBar = (
  { shortcuts = 'window', root, fullscreen: host, episodeNavigation, sourceSwitch }: {
    shortcuts?: 'window' | 'player'
    root: RefObject<HTMLDivElement | null>
    fullscreen?: HostFullscreen
    episodeNavigation?: EpisodeNavigation
    sourceSwitch?: SourceSwitch
  },
) => {
  const player = usePlayer()
  const { format } = useLabels()
  const paused = usePlayer((state) => state.paused)
  const currentTime = usePlayer((state) => state.currentTime)
  const duration = usePlayer((state) => state.duration)
  const isLive = usePlayer((state) => state.isLive)
  const liveSeekable = usePlayer((state) => state.liveSeekable)
  // a seek in flight reads as its destination, so the clock answers the click at once
  const seekingTo = usePlayer((state) => state.seekingTo)
  const ownFullscreen = usePlayer((state) => state.fullscreen)
  const fullscreen = host ? host.active : ownFullscreen
  // a phone may refuse it to a page, and to a video element as well, and has none for music
  const canFullscreen = usePlayer((state) => state.fullscreenAvailability !== 'unsupported') || !!host
  // through a ref, so the key listener below is not re-added for a host's inline object on every render
  const latestHost = useRef(host)
  latestHost.current = host
  const hideUI = usePlayer((state) => state.hideUI)
  const togglePictureInPicture = usePlayer((state) => state.togglePictureInPicture)
  const pictureInPictureMode = usePlayer((state) => state.pictureInPictureMode)
  const burnedInSubtitles = usePlayer((state) => state.burnedInSubtitles)
  const inWindow = usePlayer((state) => state.inPictureInPictureWindow)
  const remotePlaybackAvailability = usePlayer((state) => state.remotePlaybackAvailability)
  const remotePlaybackState = usePlayer((state) => state.remotePlaybackState)
  const toggleRemotePlayback = usePlayer((state) => state.toggleRemotePlayback)
  const showRemotePlayback = !inWindow && (remotePlaybackAvailability === 'available' || remotePlaybackState !== 'disconnected')
  const view = usePlayerWindow()
  const passThrough = usePlayer((state) => state.passThroughPictureInPicture)
  const subtitleTracks = usePlayer((state) => state.subtitleTracks)
  const wheel = useWheel((direction) => stepVolume(player, direction))
  const passThroughButton = useRef<HTMLButtonElement>(null)
  const refocus = useRef<ReturnType<typeof setInterval>>(undefined)

  const liveWindow = useMemo(
    () => (isLive ? seekWindowFromRanges(Number.POSITIVE_INFINITY, liveSeekable).window : null),
    [isLive, liveSeekable],
  )
  const burnIn = pictureInPictureMode === 'burn-in'
  // Burning nothing in is a mode with no effect, so the control stays visible and goes dead rather
  // than vanishing: the track list arrives from libav a moment after playback starts, and a button
  // that pops in late shifts every control beside it a second time.
  const hasSubtitles = subtitleTracks.length > 0

  // duration is 0 until metadata lands, so a bare equality would show replay before playback starts
  const ended = !isLive && duration > 0 && currentTime === duration
  const displayTime = seekingTo ?? currentTime
  const behindLive = isLive && liveWindow !== null && !atLiveEdge(liveWindow, displayTime)
  const canGoLive = isLive && liveWindow !== null && (behindLive || paused)

  const goLive = useCallback(() => {
    const media = player.target?.media as PlayerMedia | undefined
    const resolved = media ? resolveMediaSeekWindow(media) : { isLive, window: liveWindow }
    if (!resolved.isLive || !resolved.window || resolved.window.end <= resolved.window.start) return
    jumpTo(player, safeLiveEdge(resolved.window))
    if (media ? media.paused : player.paused) void player.play().catch(() => {})
  }, [player, isLive, liveWindow])

  // whether the last press or focus on the page landed in the player: a focused control that goes away (Skip
  // Opening, once pressed) leaves the focus on the body, and the shortcuts stay with the player through that
  const engaged = useRef(false)

  const toggleFullscreen = useCallback(() => {
    if (latestHost.current) latestHost.current.request()
    else void player.toggleFullscreen().catch(() => {})
  }, [player])

  // the settings menu's, given the element to hand the focus back to
  const toggleShortcutList = useRef<(focused?: HTMLElement) => void>(() => {})

  useEffect(() => {
    // the path, not ev.target, which a shadow root around the player retargets to its host
    const targetOf = (ev: Event) => ev.composedPath()[0] as HTMLElement | undefined
    const engage = (ev: Event) => { engaged.current = !!root.current?.contains(targetOf(ev) ?? null) }
    const onKey = (ev: KeyboardEvent, fromPlayersWindow: boolean) => {
      // on the window, so typing into a consumer's own input opts out
      const target = targetOf(ev)
      if (target?.isContentEditable || /^(input|textarea|select)$/i.test(target?.tagName ?? '')) return
      // Ctrl+F, Alt+Left and the like are the browser's, but Windows reports AltGr, which types < and > on some
      // layouts, as Ctrl and Alt
      if ((ev.ctrlKey || ev.metaKey || ev.altKey) && !ev.getModifierState('AltGraph')) return
      // Space presses the button that has the focus in an open menu
      if (ev.key === ' ' && target?.closest('.popover :is([tabindex="0"], button)')) return
      const fromPlayer = fromPlayersWindow || root.current?.contains(target ?? null)
        || (target === root.current?.ownerDocument.body && engaged.current)
      const fullscreen = latestHost.current ? latestHost.current.active : player.fullscreen
      if (shortcuts === 'player' && !fullscreen && !fromPlayer) return

      const key = keyOf(ev)
      const match = findShortcutForKey(key, player.state.keybinds)
      if (!match?.shortcut.available(player)) return
      if (match.shortcut.repeats || !ev.repeat) {
        match.shortcut.run({
          player,
          toggleFullscreen,
          toggleShortcutList: () => toggleShortcutList.current(target),
          format,
        }, key, match.keyIndex)
      }
      ev.preventDefault()
    }
    // The page's window keeps its listeners while the player is elsewhere, so the 'window' shortcuts still work from
    // the page. A picture in picture window holds nothing but the player, so every key there is the player's.
    const fromPage = (ev: KeyboardEvent) => onKey(ev, false)
    const fromViewer = (ev: KeyboardEvent) => onKey(ev, inWindow)
    const windows = view === window ? [window] : [window, view]
    for (const target of windows) {
      target.addEventListener('keydown', target === window ? fromPage : fromViewer)
      target.addEventListener('pointerdown', engage, true)
      target.addEventListener('focusin', engage, true)
    }
    return () => {
      for (const target of windows) {
        target.removeEventListener('keydown', target === window ? fromPage : fromViewer)
        target.removeEventListener('pointerdown', engage, true)
        target.removeEventListener('focusin', engage, true)
      }
    }
  }, [player, shortcuts, root, toggleFullscreen, view, inWindow, format])

  // Moving too (not only entering): after leaving picture in picture the pointer is often still on
  // the control, and entering fired long ago. Never for a finger, whose tap is already on its way to
  // this button when it arrives, so arming would only flip the host's frame for nothing.
  const armPassThrough = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!passThrough || passThrough.active || passThrough.armed || event.pointerType === 'touch') return
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect()
    passThrough.arm({ left, top, width, height })
  }

  // The click that went through took focus into the host's frame with it, and the shortcuts above
  // listen on this window. Only a frame inside this player's picture counts, so a window blur while
  // armed (Alt+Tab) or focus the viewer put elsewhere, a chat input say, is left where it is.
  const armed = !!passThrough?.armed
  useEffect(() => {
    if (!armed) return
    clearInterval(refocus.current)
    let until = Infinity
    const poll = setInterval(() => {
      if (Date.now() > until) {
        clearInterval(poll)
        return
      }
      const button = passThroughButton.current
      const focused = document.activeElement
      if (button && focused?.tagName === 'IFRAME' && focused.closest('.video')?.parentElement?.contains(button)) {
        button.focus({ preventScroll: true })
      }
    }, REFOCUS_POLL)
    refocus.current = poll
    // entering picture in picture disarms, which can come before the next tick
    return () => { until = Date.now() + REFOCUS_AFTER }
  }, [armed])
  useEffect(() => () => clearInterval(refocus.current), [])

  return (
    // Armed, the whole bar takes no pointer events, or the rows around the control would still catch
    // the click at its box. The chrome's layer covers everything but the control meanwhile.
    <div
      className='control-bar'
      css={style}
      style={{ ...hideUI ? { opacity: '0', pointerEvents: 'none' } : armed ? { pointerEvents: 'none' } : {} }}
    >
      <ProgressBar />
      <div className='actions'>
        <div className='left'>
          <TooltipDisplay
            id='play'
            tooltipPlace='top-start'
            text={
              <button
                className='play'
                type='button'
                onClick={() => togglePlayerPlayback(player)}
                // This one genuinely changes what it does, so the name changes with it rather than
                // carrying a pressed state. Replay is a third action, not an on or off.
                aria-label={format(ended ? LABELS.replay : paused ? LABELS.play : LABELS.pause)}
              >
                {
                  ended
                    ? <RotateCcw />
                    : paused
                      ? <Play />
                      : <Pause />
                }
              </button>
            }
            toolTipText={
              <span>{format(ended ? LABELS.replayKey : paused ? LABELS.playKey : LABELS.pauseKey)}</span>
            }
          />
          {episodeNavigation?.previous
            ? (() => {
              const previousLabel = episodeNavigation.previous.title?.trim() || format(LABELS.previousEpisode)
              return (
                <TooltipDisplay
                  id='previous-episode'
                  tooltipPlace='top-start'
                  text={
                    <button
                      className='previous'
                      type='button'
                      onClick={() => episodeNavigation.previous?.request()}
                      aria-label={previousLabel}
                    >
                      <SkipBack />
                    </button>
                  }
                  toolTipText={<span>{previousLabel}</span>}
                />
              )
            })()
            : null}
          {episodeNavigation?.next
            ? (() => {
              const nextLabel = episodeNavigation.next.title?.trim() || format(LABELS.nextEpisode)
              return (
                <TooltipDisplay
                  id='next-episode'
                  tooltipPlace='top-start'
                  text={
                    <button
                      className='next'
                      type='button'
                      onClick={() => episodeNavigation.next?.request()}
                      aria-label={nextLabel}
                    >
                      <SkipForward />
                    </button>
                  }
                  toolTipText={<span>{nextLabel}</span>}
                />
              )
            })()
            : null}
          <Sound ref={wheel}/>
          {isLive ? (
            <>
              <TooltipDisplay
                id='go-live'
                tooltipPlace='top-start'
                disabled={!canGoLive}
                text={
                  <button
                    className='go-live'
                    type='button'
                    onClick={goLive}
                    disabled={!canGoLive}
                    aria-label={format(LABELS.goLive)}
                    data-live-state={behindLive ? 'behind' : 'live'}
                  >
                    <span className='live-dot' aria-hidden='true' />
                    <span>{format(LABELS.live)}</span>
                  </button>
                }
                toolTipText={<span>{format(LABELS.goLive)}</span>}
              />
              {behindLive && liveWindow ? (
                <div className='time live-offset'>
                  {formatLiveOffset(liveWindow, displayTime, format(LABELS.live))}
                </div>
              ) : null}
            </>
          ) : (
            <div className='time'>
              {formatMediaTime(displayTime, duration)}
            </div>
          )}
        </div>
        <div className='right'>
          <ErrorsAction />
          {episodeNavigation?.list
            ? (() => {
              const label = episodeNavigation.list.title?.trim() || format(LABELS.episodes)
              return (
                <TooltipDisplay
                  id='episodes'
                  tooltipPlace='top-end'
                  text={
                    <button
                      className='episodes'
                      type='button'
                      onClick={episodeNavigation.list.request}
                      aria-label={label}
                    >
                      <ListVideo />
                    </button>
                  }
                  toolTipText={<span>{label}</span>}
                />
              )
            })()
            : null}
          {sourceSwitch
            ? (() => {
              const label = sourceSwitch.title?.trim() || format(LABELS.switchSource)
              return (
                <TooltipDisplay
                  id='source-switch'
                  tooltipPlace='top-end'
                  text={
                    <button
                      className='source-switch'
                      type='button'
                      onClick={sourceSwitch.request}
                      aria-label={label}
                    >
                      <Layers />
                    </button>
                  }
                  toolTipText={<span>{label}</span>}
                />
              )
            })()
            : null}
          <SubtitlesAction />
          <SettingsAction toggleShortcutList={toggleShortcutList} />
          {showRemotePlayback
            ? (
              <TooltipDisplay
                id='remote-playback'
                tooltipPlace='top-end'
                text={
                  <button
                    className='remote-playback'
                    type='button'
                    data-state={remotePlaybackState}
                    onClick={() => { void toggleRemotePlayback().catch(() => {}) }}
                    aria-label={format(LABELS.cast)}
                    aria-pressed={remotePlaybackState !== 'disconnected'}
                  >
                    {remotePlaybackState === 'connected' ? <CastConnected /> : <Cast />}
                  </button>
                }
                toolTipText={
                  <span>
                    {format(remotePlaybackState === 'connected'
                      ? LABELS.casting
                      : remotePlaybackState === 'connecting'
                        ? LABELS.connecting
                        : LABELS.cast)}
                  </span>
                }
              />
            )
            : null}
          {passThrough
            ? (
              <TooltipDisplay
                id='picture-in-picture'
                tooltipPlace='top-end'
                text={
                  <button
                    ref={passThroughButton}
                    className={passThrough.armed ? 'picture-in-picture armed' : 'picture-in-picture'}
                    type='button'
                    onPointerEnter={armPassThrough}
                    onPointerMove={armPassThrough}
                    // Out of picture in picture the click was meant for the host's document, so one
                    // that lands here instead (a key press) has nothing it could do.
                    onClick={passThrough.active ? passThrough.exit : undefined}
                    aria-label={format(LABELS.pictureInPicture)}
                    aria-pressed={passThrough.active}
                  >
                    <img src={pictureInPicture} alt='' />
                  </button>
                }
                toolTipText={
                  <span>{format(passThrough.active ? LABELS.exitPictureInPicture : LABELS.pictureInPicture)}</span>
                }
              />
            )
            : togglePictureInPicture
            ? (
              <TooltipDisplay
                id='picture-in-picture'
                tooltipPlace='top-end'
                text={
                  <button
                    className='picture-in-picture'
                    type='button'
                    onClick={togglePictureInPicture}
                    disabled={burnIn && !hasSubtitles}
                    // Static name with the state on `aria-pressed`, rather than a name that changes
                    // on activation: one announces the state once, the other announces it twice and
                    // renames the control while the pointer is on it.
                    aria-label={format(burnIn ? LABELS.burnIn : LABELS.pictureInPicture)}
                    aria-pressed={burnIn ? burnedInSubtitles : pictureInPictureMode === 'document' ? inWindow : undefined}
                  >
                    {/* The glyph carries the on state, which is what every other toggle in this bar
                        does. It used to be carried by an accent stroke instead, and that was the only
                        blue in the chrome. */}
                    {burnIn
                      ? burnedInSubtitles
                        ? <SubtitlesInPicture />
                        : <SubtitlesOutsidePicture />
                      : <img src={pictureInPicture} alt='' />}
                  </button>
                }
                toolTipText={
                  <span>
                    {format(!burnIn
                      ? inWindow ? LABELS.exitPictureInPicture : LABELS.pictureInPicture
                      : !hasSubtitles
                          ? LABELS.noSubtitles
                          : burnedInSubtitles
                            ? LABELS.burnedIn
                            : LABELS.burnInOffer)}
                  </span>
                }
              />
            )
            : null}
          {inWindow || !canFullscreen ? null : (
            <TooltipDisplay
              id='full-screen'
              tooltipPlace='top-end'
              text={
                <button
                  className='full-screen'
                  type='button'
                  onClick={toggleFullscreen}
                  aria-label={format(LABELS.fullScreen)}
                  aria-pressed={fullscreen}
                >
                  {
                    fullscreen
                      ? <Minimize />
                      : <Maximize />
                  }
                </button>
              }
              toolTipText={
                <span>{format(fullscreen ? LABELS.exitFullScreenKey : LABELS.fullScreenKey)}</span>
              }
            />
          )}
        </div>
      </div>
    </div>
  )
}

export default ControlBar
