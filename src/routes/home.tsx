import type { Collection } from '../app/storage'
import type { Destination } from '../app/use-imports'
import type { Playback } from '../app/use-playback'

import { memo, useEffect, useRef, useState } from 'react'
import { FilePlus2, X } from 'lucide-react'

import { warmDecoder } from '../asset-urls'
import { Browser } from '../app/browser'
import { Button } from '../app/controls'
import { Dialogs } from '../app/dialogs'
import { useSteadyFocus } from '../app/focus'
import { emptyLibrary } from '../app/library'
import { Sidebar, Toolbar } from '../app/navigation'
import { PlayerView, useTheater } from '../app/player'
import { Queue } from '../app/queue'
import { openLibrary } from '../app/storage'
import { useOutdated } from '../app/version'
import { Shown, useApp, useWorkspace, Workspace } from '../app/workspace'
import { keyOf } from '../lib/react/shortcuts'
import { followAccount, settings } from '../settings'
import '../app/style.css'

const editing = (event: Event) => {
  const target = event.target
  return target instanceof HTMLElement && (target.isContentEditable || !!target.closest('input, textarea, select'))
}

const usePageEvents = () => {
  const app = useApp()
  const [dragging, setDragging] = useState(false)
  const latest = useRef(app)
  latest.current = app
  useEffect(() => {
    const src = new URLSearchParams(location.search).get('src')
    if (src) latest.current.imports.link(src)

    const { launchQueue } = window as Window & {
      launchQueue?: { setConsumer: (receive: (launch: { files: FileSystemFileHandle[] }) => void) => void }
    }
    launchQueue?.setConsumer(({ files }) => {
      if (files.length) void latest.current.imports.openFiles(files)
    })

    const key = (event: KeyboardEvent) => {
      const { dialog, sidebar, setSidebar, selection, setSelection, playback, imports } = latest.current
      if (dialog || editing(event) || event.defaultPrevented || event.altKey || event.isComposing) return
      if (event.metaKey || event.ctrlKey) {
        if (keyOf({ key: event.key, code: event.code, shiftKey: false }) !== 'o') return
        event.preventDefault()
        if (event.shiftKey) void imports.chooseFolder()
        else void imports.chooseFiles()
        return
      }
      if (event.key === 'Escape' && !document.querySelector(':popover-open')) {
        if (sidebar) setSidebar(false)
        else if (playback.showQueue) playback.setShowQueue(false)
        else if (playback.beside) playback.setBeside(false)
        else if (playback.expanded) playback.setExpanded(false)
        else if (selection.length) setSelection([])
        else return
        // or on a tablet the browser takes the key for Back as well, and closes the next
        event.preventDefault()
      }
      if (event.key === '/' && (!playback.expanded || playback.beside)) {
        event.preventDefault()
        document.getElementById('library-search')?.focus()
      }
      if (keyOf(event) === 'q' && !event.repeat) playback.setShowQueue(!playback.showQueue)
    }

    const paste = (event: ClipboardEvent) => {
      if (editing(event) || latest.current.dialog) return
      const files = Array.from(event.clipboardData?.files ?? [])
      const text = event.clipboardData?.getData('text')?.trim()
      if (files.length) void latest.current.imports.openFiles(files)
      else if (text && /^https?:\/\//i.test(text)) latest.current.imports.link(text)
    }
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      setDragging(true)
      warmDecoder()
    }
    const leave = (event: DragEvent) => { if (!event.relatedTarget) setDragging(false) }
    const drop = (event: DragEvent) => {
      setDragging(false)
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      const { playlist, imports, dialog } = latest.current
      if (dialog) return
      const target = event.target instanceof Element ? event.target : null
      const destination: Destination = target?.closest('.queue') ? 'queue'
        : playlist && target?.closest('.browser') ? { playlist: playlist.id } : 'play'
      void imports.drop(event.dataTransfer, destination)
    }

    window.addEventListener('keydown', key)
    document.addEventListener('paste', paste)
    document.addEventListener('dragenter', over, true)
    document.addEventListener('dragover', over, true)
    document.addEventListener('dragleave', leave)
    document.addEventListener('drop', drop, true)
    return () => {
      window.removeEventListener('keydown', key)
      document.removeEventListener('paste', paste)
      document.removeEventListener('dragenter', over, true)
      document.removeEventListener('dragover', over, true)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('drop', drop, true)
    }
  }, [])
  return dragging
}

const covers = ({ expanded, beside }: Playback) => expanded && !beside

/** Not drawn while the player covers it, but for the card of each film that begins, which the focus comes back to. */
const Shelves = memo(({ app }: { app: ReturnType<typeof useApp> }) => (
  <Shown.Provider value={app}>
    <Sidebar />
    <main>
      <Toolbar />
      <Browser />
    </main>
  </Shown.Provider>
), ({ app: { playback: before } }, { app: { playback: now } }) => covers(before) && covers(now) && before.current === now.current)

const Desk = () => {
  const app = useApp()
  const { playback, imports, message } = app
  const { playing, expanded, showQueue, pending, offline, beside } = playback
  const theater = useTheater()
  const dragging = usePageEvents()
  const { outdated, ignore } = useOutdated(playing)
  useSteadyFocus()
  const { scanning } = imports

  return (
    <div className="player-app" ref={theater.ref} data-expanded={expanded} data-queue={showQueue} data-playing={!!playing} data-beside={beside}>
      <input hidden type="file" multiple aria-label="Open media files" onChange={event => {
        void imports.openFiles(Array.from(event.currentTarget.files ?? []))
        event.currentTarget.value = ''
      }} />
      <div className="library" hidden={covers(playback)}><Shelves app={app} /></div>
      {playing && (
        <section aria-label="Player" className="stage" {...theater.session}>
          <PlayerView key={playing.sequence} playing={playing} leave={theater.leave} fullscreen={theater.fullscreen} />
        </section>
      )}
      {showQueue && <Queue />}
      <Dialogs />
      <div className="notifications" role="status">
        {message && <div>{message}</div>}
        {pending && <div>{offline ? 'No connection. Waiting to open' : 'Opening'} {pending.name}<Button icon={X} label="Cancel opening" onClick={playback.cancel} /></div>}
        {scanning && <div>Scanning {scanning.name} · {scanning.count}<Button icon={X} label="Stop scanning" onClick={imports.stop} /></div>}
        {outdated && (
          <div>
            New version available<Button onClick={() => location.reload()}>Reload</Button>
            <Button icon={X} label="Not now" onClick={ignore} />
          </div>
        )}
      </div>
      {dragging && <div className="dropping"><FilePlus2 size={32} />Drop media here</div>}
    </div>
  )
}

const LibraryApp = ({ store }: { store: Collection }) => {
  const app = useWorkspace(store)
  // Asking FKN puts its bar over the page, so that is left to those who use their account here. For everyone else the
  // settings panel asks, once they open it.
  useEffect(() => {
    if (!settings.hasAccount()) return
    const later = setTimeout(() => void followAccount().catch(() => {}), 1500)
    return () => clearTimeout(later)
  }, [])
  return <Workspace.Provider value={app}><Desk /></Workspace.Provider>
}

export const Home = () => {
  const [store, setStore] = useState<Collection>()
  const [limited, setLimited] = useState(false)
  useEffect(() => {
    let active = true
    void openLibrary().then(data => {
      if (active) setStore(data)
    }, () => {
      if (!active) return
      setLimited(true)
      setStore({
        data: emptyLibrary(), history: {}, access: new Map(),
        save: () => Promise.resolve(), remember: () => Promise.resolve(), follow: () => () => {},
      })
    })
    return () => { active = false }
  }, [])
  if (!store) return <div className="opening" role="status">Opening library…</div>
  return (
    <>
      {limited && <button type="button" className="limited" onClick={() => setLimited(false)}>Storage unavailable. Using this tab only. ×</button>}
      <LibraryApp store={store} />
    </>
  )
}

export default Home
