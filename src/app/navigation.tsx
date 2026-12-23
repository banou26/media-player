import type { LucideIcon } from 'lucide-react'
import type { Page, Sort } from './library'

import { useLayoutEffect, useRef } from 'react'
import {
  ArrowDownAZ, ArrowDownZA, ArrowUpDown, Check, ChevronLeft, ChevronRight, CirclePlus, Clock3, Clapperboard,
  FileInput, FilePlus2, Folder, FolderPlus, Heart, History, House, Keyboard, LayoutGrid, Link2, List, ListMusic,
  ListPlus, ListVideo, Menu as MenuIcon, Music, Plus, Search, Settings2, X,
} from 'lucide-react'

import { allowMedia, Button, draggedIds, focusFirst, Menu } from './controls'
import { refocus } from './focus'
import logo from './player.svg'
import { useApp } from './workspace'

const pages = {
  home: { icon: House, label: 'Home' },
  videos: { icon: Clapperboard, label: 'Videos' },
  music: { icon: Music, label: 'Music' },
  links: { icon: Link2, label: 'Links' },
  recent: { icon: History, label: 'Recent' },
  favorites: { icon: Heart, label: 'Favorites' },
} as const

const sorts: [Sort, string, LucideIcon][] = [
  ['name', 'Name A to Z', ArrowDownAZ], ['descending', 'Name Z to A', ArrowDownZA],
  ['added', 'Recently added', CirclePlus], ['recent', 'Recently played', History],
  ['unwatched', 'Unwatched first', Clock3], ['watched', 'Watched first', Check],
]

const NavItem = ({ page, label, icon: Icon, active }: {
  page: Page, label: string, icon: LucideIcon, active: boolean
}) => {
  const app = useApp()
  const destination = typeof page === 'object' && 'playlist' in page ? page : undefined
  return (
    <button type="button" className="nav-item" aria-current={active ? 'page' : undefined} title={label}
      onClick={() => app.go(page)}
      onDragOver={destination && allowMedia}
      onDrop={destination && (event => {
        const ids = draggedIds(event.dataTransfer, app.items)
        if (ids.length) app.add(ids, destination)
      })}>
      <Icon size={19} aria-hidden="true" />
      <span dir="auto">{label}</span>
    </button>
  )
}

export const Sidebar = () => {
  const { page, library, folder, playlist, show, imports, sidebar, setSidebar, go } = useApp()
  const nav = useRef<HTMLElement>(null)
  const opener = useRef<Element>(null)
  useLayoutEffect(() => {
    const { activeElement } = document
    if (sidebar) {
      opener.current = activeElement
      refocus(nav.current!.querySelector('[aria-current]') ?? nav.current!.querySelector('button'))
    } else if (nav.current!.contains(activeElement)) refocus(opener.current)
  }, [sidebar])
  return (
    <>
      {sidebar && <button type="button" className="drawer-shade" aria-label="Close navigation" onClick={() => setSidebar(false)} />}
      <nav className="sidebar" aria-label="Library" data-open={sidebar} ref={nav} onBlur={({ currentTarget, relatedTarget }) => {
        // Tab went on to what it covers
        if (relatedTarget && !currentTarget.contains(relatedTarget) && !relatedTarget.matches('.drawer-shade')) setSidebar(false)
      }}>
        <div className="brand">
          <button type="button" onClick={() => go('home')}><img src={logo} alt="" />FKN <span>Player</span></button>
          <Button className="mobile" icon={X} label="Close sidebar" onClick={() => setSidebar(false)} />
        </div>
        <div className="nav-scroll">
          {(Object.keys(pages) as (keyof typeof pages)[]).map(key =>
            <NavItem key={key} page={key} {...pages[key]} active={key === page} />)}
          <div className="nav-heading"><span role="heading" aria-level={2}>Folders</span>
            {!!library.folders.length && <Button icon={Plus} label="Add folder" onClick={() => void imports.chooseFolder()} />}
          </div>
          {library.folders.map(root =>
            <NavItem key={root.id} icon={Folder} label={root.name} active={folder?.id === root.id}
              page={{ folder: root.id, directory: '' }} />)}
          {!library.folders.length && <button type="button" className="nav-item muted" onClick={() => void imports.chooseFolder()}>
            <FolderPlus size={19} />Add folder
          </button>}
          <div className="nav-heading"><span role="heading" aria-level={2}>Playlists</span>
            {!!library.playlists.length && <Button icon={Plus} label="Create playlist" onClick={() => show({ type: 'create' })} />}
          </div>
          {library.playlists.map(list =>
            <NavItem key={list.id} icon={ListMusic} label={list.name} active={playlist?.id === list.id}
              page={{ playlist: list.id }} />)}
          {!library.playlists.length && <button type="button" className="nav-item muted" onClick={() => show({ type: 'create' })}>
            <ListPlus size={19} />New playlist
          </button>}
        </div>
        <div className="nav-bottom">
          <button type="button" className="nav-item" onClick={() => show({ type: 'settings' })}><Settings2 size={19} />Settings</button>
          <Button icon={Keyboard} label="Library shortcuts" onClick={() => show({ type: 'help' })} />
        </div>
      </nav>
    </>
  )
}

export const Breadcrumbs = () => {
  const { page, playlist, folder, directory, go, search } = useApp()
  if (search) return <h1 tabIndex={-1}>Search</h1>
  if (typeof page === 'string') return <h1 tabIndex={-1}>{pages[page].label}</h1>
  if (!folder) return <h1 tabIndex={-1} dir="auto">{playlist?.name ?? 'Library'}</h1>
  const parts = directory.split('/').filter(Boolean)
  return (
    <div className="breadcrumbs">
      {[folder.name, ...parts].map((name, index) =>
        index === parts.length ? <h1 key={index} tabIndex={-1} dir="auto">{name}</h1> : (
          <div key={index}>
            <button type="button" title={name} dir="auto" onClick={() => go({ folder: folder.id, directory: parts.slice(0, index).join('/') + (index ? '/' : '') })}>
              {name}
            </button>
            <ChevronRight size={14} />
          </div>
        ))}
    </div>
  )
}

export const Toolbar = () => {
  const { canBack, canForward, travel, setSidebar, search, find, imports, show, playback, library } = useApp()
  return (
    <header className="toolbar">
      <Button icon={MenuIcon} className="mobile" label="Show navigation" onClick={() => setSidebar(true)} />
      <div className="travel">
        <Button icon={ChevronLeft} label="Go back" disabled={!canBack} onClick={() => travel(-1)} />
        <Button icon={ChevronRight} label="Go forward" disabled={!canForward} onClick={() => travel(1)} />
      </div>
      <div className="search">
        <Search size={17} />
        <input type="search" id="library-search" aria-label="Search library" placeholder="Search library" value={search}
          onChange={event => find(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); focusFirst() }
            if (event.key === 'Escape') { event.preventDefault(); find(''); event.currentTarget.blur() }
          }} />
        {search ? <Button icon={X} label="Clear search" onClick={() => {
          find('')
          document.getElementById('library-search')!.focus()
        }} /> : <kbd>/</kbd>}
      </div>
      <div className="toolbar-actions">
        <Menu icon={Plus} label="Add media" title={<span>Add</span>} className="add">
          <Button icon={FilePlus2} onClick={() => void imports.chooseFiles()}>Open files</Button>
          <Button icon={FolderPlus} onClick={() => void imports.chooseFolder()}>Add folder</Button>
          <Button icon={Link2} onClick={() => show({ type: 'link' })}>Open link</Button>
          <hr />
          <Button icon={ListPlus} onClick={() => show({ type: 'create' })}>New playlist</Button>
          <Button icon={FileInput} onClick={() => void imports.choosePlaylist()}>Import playlist</Button>
        </Menu>
        {playback.beside && <Button icon={X} label="Close library" onClick={() => playback.setBeside(false)} />}
        {!playback.beside && <Button icon={ListVideo} className="queue-toggle" label={playback.showQueue ? 'Hide queue' : 'Show queue'}
          aria-pressed={playback.showQueue} onClick={() => playback.setShowQueue(!playback.showQueue)}>
          {library.queue.length > 0 && <span>{library.queue.length}</span>}
        </Button>}
      </div>
    </header>
  )
}

export const ViewOptions = ({ sortable = true }: { sortable?: boolean }) => {
  const { library, patch, playback } = useApp()
  return (
    <div className="view-options">
      {sortable && <Menu icon={ArrowUpDown} label="Sort by">
        {sorts.map(([key, label, icon]) =>
          <Button key={key} icon={icon} aria-pressed={library.sort === key} onClick={() => patch({ sort: key })}>{label}</Button>)}
      </Menu>}
      {!playback.beside && <>
        <Button icon={LayoutGrid} label="Grid view" aria-pressed={library.grid} onClick={() => patch({ grid: true })} />
        <Button icon={List} label="List view" aria-pressed={!library.grid} onClick={() => patch({ grid: false })} />
      </>}
    </div>
  )
}
