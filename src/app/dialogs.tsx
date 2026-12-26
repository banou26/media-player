import type { ReactNode } from 'react'
import type { Playlist } from './library'

import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, Check, FilePlus2, FolderOpen, ListMusic, Plus, Trash2, X } from 'lucide-react'

import { Button } from './controls'
import { natural, searchable, toggle } from './library'
import { Licences } from './licences'
import { Preferences } from './preferences'
import { useApp } from './workspace'

const Modal = ({ title, children }: { title: string, children: ReactNode }) => {
  const { show } = useApp()
  const ref = useRef<HTMLDialogElement>(null)
  const pressedOutside = useRef(false)
  // A layout effect, since its cleanup still finds the dialog on the page. Closed any later, it gives no focus back.
  useLayoutEffect(() => {
    const modal = ref.current!
    modal.showModal()
    modal.querySelector<HTMLInputElement>('input:not([type=checkbox])')?.focus()
    return () => modal.close()
  }, [])
  const heading = useRef<HTMLHeadingElement>(null)
  // one step led to another, and what was pressed for it is gone
  useLayoutEffect(() => { if (document.activeElement === document.body) heading.current!.focus() }, [title])
  return (
    <dialog ref={ref} className="modal" aria-labelledby="modal-title"
      onCancel={() => show(undefined)}
      onKeyDown={event => event.stopPropagation()}
      onPointerDown={event => { pressedOutside.current = event.target === ref.current }}
      onClick={event => { if (pressedOutside.current && event.target === ref.current) show(undefined) }}>
      <div className="modal-content">
        <div className="modal-head">
          <h2 id="modal-title" ref={heading} tabIndex={-1}>{title}</h2>
          <Button icon={X} label="Close dialog" onClick={() => show(undefined)} />
        </div>
        {children}
      </div>
    </dialog>
  )
}

const LibraryChoices = ({ selected, onSelect, exclude = [] }: {
  selected: string[], onSelect: (ids: string[]) => void, exclude?: string[]
}) => {
  const { library } = useApp()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(40)
  const skip = new Set(exclude)
  const roots = new Map(library.folders.map(dir => [dir.id, dir.name]))
  const path = (item: typeof library.media[number]) => item.folder ? roots.get(item.folder) + '/' + item.directory : ''
  const options = library.media.filter(item => !item.missing && !skip.has(item.id)
    && searchable(path(item) + item.name).includes(searchable(query.trim())))
    .sort((a, b) => natural(path(a) + a.name, path(b) + b.name))
  return (
    <div className="library-choices">
      <input type="search" value={query} aria-label="Find media" placeholder="Find media" onChange={event => setQuery(event.target.value)} />
      <div>
        {options.slice(0, limit).map(item => {
          return (
            <label key={item.id} className="check">
              <input type="checkbox" checked={selected.includes(item.id)} onChange={() => onSelect(toggle(selected, item.id))} />
              <span className="title-block">
                <strong title={item.name} dir="auto">{item.name}</strong>
                {item.folder && <small dir="auto">{path(item)}</small>}
              </span>
            </label>
          )
        })}
        {!options.length && <p>{query ? 'No matching media' : 'No more items to add'}</p>}
        {options.length > limit && <Button onClick={() => setLimit(limit + 40)}>Show more</Button>}
      </div>
    </div>
  )
}

const PickMedia = ({ playlist }: { playlist: Playlist }) => {
  const { add, show } = useApp()
  const [selected, setSelected] = useState<string[]>([])
  return (
    <Modal title={'Add to ' + playlist.name}>
      <form onSubmit={event => {
        event.preventDefault()
        if (!selected.length) return
        add(selected, { playlist: playlist.id })
        show(undefined)
      }}>
        <LibraryChoices selected={selected} onSelect={setSelected} exclude={playlist.ids} />
        <div className="modal-actions">
          <Button onClick={() => show(undefined)}>Cancel</Button>
          <Button className="primary" type="submit" disabled={!selected.length}>Add selected{selected.length ? ' (' + selected.length + ')' : ''}</Button>
        </div>
      </form>
    </Modal>
  )
}

const PlaylistForm = ({ list, ids }: { list?: Playlist, ids: string[] }) => {
  const { library, add, show, savePlaylist, savingPlaylist: saving, go, playback, items } = useApp()
  const [text, setText] = useState(list?.name ?? '')
  const name = text.trim()
  const taken = library.playlists.some(p => p.id !== list?.id && p.name.normalize().toLowerCase() === name.normalize().toLowerCase())
  const existing = !list && !!ids.length && !!library.playlists.length
  const [selected, setSelected] = useState(ids)
  const temporary = selected.some(id => items.get(id)?.temporary)
  return (
    <Modal title={list ? 'Rename playlist' : existing ? 'Add to playlist' : 'New playlist'}>
      {existing && <div className="playlist-choices" inert={saving}>
        {library.playlists.map(p => {
          const included = ids.every(id => p.ids.includes(id))
          return <Button key={p.id} icon={ListMusic} disabled={included}
            onClick={() => { add(ids, { playlist: p.id }); show(undefined) }}>
            <span dir="auto">{p.name}</span>{included ? <Check size={16} /> : <Plus size={16} />}
          </Button>
        })}
      </div>}
      <form aria-busy={saving} onSubmit={async event => {
        event.preventDefault()
        if (!name || taken || saving) return
        const form = event.currentTarget
        const id = await savePlaylist(name, selected, list)
        if (!form.isConnected) return
        if (!list) {
          go({ playlist: id })
          if (playback.expanded) playback.setExpanded(false)
        }
        show(undefined)
      }}>
        <label htmlFor="playlist-name">{existing ? 'Or create a playlist' : 'Playlist name'}</label>
        <input id="playlist-name" disabled={saving} value={text} placeholder="Playlist name" maxLength={100}
          onChange={event => setText(event.target.value)} />
        {taken && <small role="alert">This name is taken.</small>}
        {!list && !ids.length && !!library.media.length && <details inert={saving}>
          <summary>Choose from library{selected.length ? ' (' + selected.length + ')' : ''}</summary>
          <LibraryChoices selected={selected} onSelect={setSelected} />
        </details>}
        {temporary && <small>Temporary links expire when you close this tab.</small>}
        <div className="modal-actions">
          <Button onClick={() => show(undefined)}>{saving ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" className="primary" disabled={!name || taken || saving}>{saving ? 'Saving…' : list ? 'Save' : 'Create playlist'}</Button>
        </div>
      </form>
    </Modal>
  )
}

const isAddress = (text: string) => {
  try {
    const { username, password } = new URL(text)
    return /^https?:\/\//i.test(text) && !username && !password
  } catch { return false }
}

const OpenLink = () => {
  const { imports, show } = useApp()
  const [value, setValue] = useState('')
  const [save, setSave] = useState(true)
  const text = value.trim()
  const temporary = /[?#]/.test(text)
  const valid = isAddress(text)
  return (
    <Modal title="Open link">
      <form onSubmit={event => {
        event.preventDefault()
        if (valid && imports.link(text, save)) show(undefined)
      }}>
        <label htmlFor="media-url">Media, stream or M3U URL</label>
        <input type="url" id="media-url" value={value} placeholder="https://..." onChange={event => setValue(event.target.value)} />
        {text && !valid && <small role="alert">Enter an HTTP or HTTPS link without login details.</small>}
        <label className="check">
          <input type="checkbox" disabled={temporary} checked={save && !temporary} onChange={event => setSave(event.target.checked)} />
          {temporary ? 'Temporary link' : 'Save to Links'}
        </label>
        <div className="modal-actions"><Button type="submit" icon={ArrowRight} className="primary" disabled={!valid}>Open</Button></div>
      </form>
    </Modal>
  )
}

export const Dialogs = () => {
  const { dialog, show, library, imports, clearLibrary } = useApp()
  if (!dialog) return null
  switch (dialog.type) {
    case 'create': return <PlaylistForm ids={[]} />
    case 'add': return <PlaylistForm ids={dialog.ids} />
    case 'rename': return <PlaylistForm list={dialog.playlist} ids={[]} />
    case 'pick': return <PickMedia playlist={dialog.playlist} />
    case 'link': return <OpenLink />
    case 'settings': return <Modal title="Settings"><Preferences /></Modal>
    case 'licences': return <Modal title="Licences"><Licences back={() => show({ type: 'settings' })} /></Modal>
    case 'privacy': return (
      <Modal title="Storage and privacy">
        <p>Local media stays on your device. This browser keeps the library, playlists, saved links and moments, settings and access to files you choose. Playback history is optional.</p>
        <p>The settings ask fkn.app whether you are signed in. If you are, your player settings are also kept in your FKN account, encrypted by this browser: subtitle look, languages, volume, and the sound, picture and autoplay choices. Your other devices and the apps that show videos in this player use the same ones. FKN sees the size of that file and when it changes, not what is in it.</p>
        <p>Opening a web link connects to its provider. Links with query parameters or fragments last only for this session.</p>
        <div className="modal-actions">
          <Button onClick={() => show({ type: 'settings' })}>Back</Button>
          <Button icon={Trash2} className="danger" onClick={clearLibrary}>Clear library</Button>
        </div>
      </Modal>
    )
    case 'help': return (
      <Modal title="Library shortcuts">
        {[['Search library', '/'], ['Open files', 'Ctrl / ⌘ + O'], ['Add folder', 'Ctrl / ⌘ + Shift + O'],
          ['Move between items', 'Arrow keys'], ['Select several', 'Ctrl / ⌘ + click'], ['Select a range', 'Shift + click'],
          ['Show queue', 'Q'], ['Back to library', 'Esc']].map(([label, key]) =>
          <div className="setting" key={key}>{label}<kbd>{key}</kbd></div>)}
      </Modal>
    )
    case 'reconnect': {
      const { item } = dialog.request
      const folder = library.folders.find(root => root.id === item.folder)
      return (
        <Modal title={folder ? 'Reconnect folder' : 'Reconnect file'}>
          <p>Choose “{folder?.name ?? item.name}” to play this item.</p>
          <div className="modal-actions">
            <Button onClick={() => show(undefined)}>Cancel</Button>
            <Button className="primary" icon={folder ? FolderOpen : FilePlus2} onClick={() => {
              show(undefined)
              if (folder) void imports.chooseFolder(folder, dialog.request)
              else void imports.chooseFiles('play', dialog.request)
            }}>{folder ? 'Choose folder' : 'Choose file'}</Button>
          </div>
        </Modal>
      )
    }
    case 'confirm': return (
      <Modal title={dialog.title}>
        <div className="modal-actions">
          <Button onClick={() => show(undefined)}>Cancel</Button>
          <Button className="primary" onClick={() => { dialog.accept(); show(undefined) }}>{dialog.action}</Button>
        </div>
      </Modal>
    )
  }
}
