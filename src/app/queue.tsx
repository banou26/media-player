import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowDown, ArrowUp, FilePlus2, GripVertical, ListMusic, ListStart, ListVideo, Play, Plus,
  Repeat, Repeat1, Shuffle, Trash2, X,
} from 'lucide-react'

import { Artwork } from './artwork'
import { allowMedia, Button, draggedIds, mediaType, Menu } from './controls'
import { refocus } from './focus'
import { fileTitle, shuffled } from './library'
import { useApp } from './workspace'

/** Keep a few rows on each side for keyboard focus and drag targets, even on very long channel lists. */
const useQueueWindow = (length: number, active: number, current?: string) => {
  const ref = useRef<HTMLDivElement>(null)
  // 6rem, which is more than 60 px where the browser's text is set larger
  const [rowHeight] = useState(() => 6 * parseFloat(getComputedStyle(document.documentElement).fontSize))
  const [range, setRange] = useState(() => {
    const start = Math.max(0, active - 12)
    return { start, end: start + 24 }
  })
  // once per item, since an edit of the queue changes the place of the active one too
  useLayoutEffect(() => {
    const panel = ref.current
    if (!panel || active < 0) return
    const top = active * rowHeight
    if (top < panel.scrollTop) panel.scrollTop = top
    else if (top + rowHeight > panel.scrollTop + panel.clientHeight) panel.scrollTop = top + rowHeight - panel.clientHeight
  }, [current])
  useLayoutEffect(() => {
    const panel = ref.current
    if (!panel) return
    const sync = () => {
      const start = Math.max(0, Math.floor(panel.scrollTop / rowHeight) - 6)
      const end = Math.ceil((panel.scrollTop + panel.clientHeight) / rowHeight) + 6
      setRange(previous => previous.start === start && previous.end === end ? previous : { start, end })
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(panel)
    panel.addEventListener('scroll', sync)
    return () => {
      observer.disconnect()
      panel.removeEventListener('scroll', sync)
    }
  }, [current, length])
  const start = Math.min(range.start, Math.max(0, length - (range.end - range.start)))
  return { ref, rowHeight, start, end: Math.min(range.end, length) }
}

export const Queue = () => {
  const { library: { queue }, items, setQueue, playback, imports, show, add, reorder, notify } = useApp()
  const { current, repeat, setRepeat, select, setShowQueue } = playback
  const { ref, rowHeight, start, end } = useQueueWindow(queue.length, current ? queue.indexOf(current) : -1, current)
  // stays there while it is scrolled out of view, or the focus would be lost with it
  const [focused, setFocused] = useState('')
  const drawn = Array.from({ length: end - start }, (_, offset) => start + offset)
  const kept = queue.indexOf(focused)
  if (kept >= end) drawn.push(kept)
  else if (kept >= 0 && kept < start) drawn.unshift(kept)
  const toggleRepeat = () => setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')
  const remove = (id: string) => setQueue(queue.filter(key => key !== id))
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const { activeElement: opener } = document
    const { current: queue } = panel
    refocus(queue!.querySelector('[aria-current=true]') ?? queue!.querySelector('[aria-label="Close queue"]'))
    return () => { if (queue!.contains(document.activeElement)) refocus(opener) }
  }, [])

  return (
    <aside aria-label="Play queue" className="queue" ref={panel} onDragOver={allowMedia}
      onDrop={event => {
        const ids = draggedIds(event.dataTransfer, items)
        if (ids.length) {
          const inserting = new Set(ids)
          setQueue([...queue.filter(id => !inserting.has(id)), ...ids])
        }
      }}>
      <div className="queue-title">
        <h2>Queue <small>{queue.length}</small></h2>
        <Button icon={Plus} label="Add files to queue" onClick={() => void imports.chooseFiles('queue')} />
        <Button icon={X} label="Close queue" onClick={() => setShowQueue(false)} />
      </div>
      {!queue.length ? (
        <div className="empty">
          <ListVideo size={34} />
          <h2>Queue is empty</h2>
          <Button className="secondary" icon={FilePlus2} onClick={() => void imports.chooseFiles('queue')}>Add files</Button>
        </div>
      ) : (
        <>
          <div className="queue-actions">
            {!current && <Button icon={Play} label="Play queue" onClick={() => select(queue[0])} />}
            <Button icon={Shuffle} label="Shuffle queue" disabled={queue.length < 2} onClick={() => {
              setQueue(shuffled(queue, current))
              if (ref.current) ref.current.scrollTop = 0
              notify('Queue shuffled')
            }} />
            <Button icon={repeat === 'one' ? Repeat1 : Repeat} label={'Repeat ' + repeat} aria-pressed={repeat !== 'off'} onClick={toggleRepeat} />
            <Button icon={ListMusic} label="Save queue as playlist" onClick={() => show({ type: 'add', ids: queue })} />
            <Button icon={Trash2} label="Clear queue" disabled={queue.length === 1 && !!current} onClick={() => setQueue(current ? [current] : [])} />
          </div>
          <div className="queue-scroll" ref={ref} role="list" aria-label="Queue order">
            <div style={{ height: queue.length * rowHeight }}>
              {drawn.map(index => {
                const id = queue[index]
                const item = items.get(id)
                if (!item) return null
                const active = id === current
                return (
                  <div key={id} className="queued" data-current={active} draggable
                    style={{ top: index * rowHeight, height: rowHeight }}
                    role="listitem" aria-posinset={index + 1} aria-setsize={queue.length}
                    onFocus={() => setFocused(id)}
                    onDragStart={event => {
                      event.dataTransfer.setData(mediaType, id)
                      event.dataTransfer.effectAllowed = 'move'
                    }}
                    onDragOver={allowMedia}
                    onDrop={event => {
                      const ids = draggedIds(event.dataTransfer, items)
                      if (!ids.length) return
                      event.stopPropagation()
                      if (ids.length === 1 && queue.includes(ids[0])) reorder('queue', queue.indexOf(ids[0]), index)
                      else {
                        const inserting = new Set(ids)
                        const rest = queue.filter(key => !inserting.has(key))
                        rest.splice(index, 0, ...ids)
                        setQueue(rest)
                      }
                    }}>
                    <GripVertical size={15} className="grip" />
                    <button type="button" className="media-link" title={item.name}
                      aria-label={'Play ' + item.name} aria-current={active}
                      onClick={() => playback.open(item)}>
                      <Artwork item={item} compact />
                      <span className="title-block">
                        <strong dir="auto">{fileTitle(item.name)}</strong>
                        {active && <small>Now playing</small>}
                      </span>
                    </button>
                    <Menu label={'Queue actions for ' + item.name}>
                      {!active && <Button icon={ListStart} onClick={() => add([id], 'next')}>Play next</Button>}
                      <Button icon={ArrowUp} disabled={!index} onClick={() => reorder('queue', index, index - 1)}>Move up</Button>
                      <Button icon={ArrowDown} disabled={index === queue.length - 1} onClick={() => reorder('queue', index, index + 1)}>Move down</Button>
                      <Button icon={ListMusic} onClick={() => show({ type: 'add', ids: [id] })}>Add to playlist</Button>
                      {!active && <Button icon={X} onClick={() => remove(id)}>Remove from queue</Button>}
                    </Menu>
                  </div>
                )
              })}
            </div>
          </div>
        </>
      )}
    </aside>
  )
}
