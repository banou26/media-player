import { useEffect, useState } from 'react'

import { Button } from './controls'

type Notice = { title: string, text: string }

const loadNotices = async (signal: AbortSignal) => {
  const response = await fetch(import.meta.env.BASE_URL + 'licenses/all.txt', { signal })
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/plain')) throw new Error('Licences unavailable')
  return (await response.text()).split(/\n={80}\n/).map(entry => {
    const [title, ...body] = entry.trim().split('\n')
    return { title, text: body.join('\n').trim() }
  })
}

export const Licences = ({ back }: { back: () => void }) => {
  const [query, search] = useState('')
  const [notices, setNotices] = useState<Notice[] | null>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    loadNotices(controller.signal).then(setNotices, () => {
      if (!controller.signal.aborted) setNotices(null)
    })
    return () => controller.abort()
  }, [attempt])
  const found = notices?.filter(({ title }) => title.toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    <input className="notice-search" type="search" aria-label="Search licences" placeholder="Search licences" value={query}
      onChange={event => search(event.currentTarget.value)} />
    <div className="licences">
      {notices === undefined && <p role="status">Loading…</p>}
      {notices === null && <p role="alert">Could not load licences. <Button onClick={() => {
        setNotices(undefined)
        retry(attempt + 1)
      }}>Try again</Button></p>}
      {found?.length === 0 && <p role="status">No matching licences</p>}
      {found?.map(({ title, text }) => <details key={title}>
        <summary>{title}</summary>
        <pre>{text}</pre>
      </details>)}
    </div>
    <div className="modal-actions"><Button onClick={back}>Back</Button></div>
  </>
}
