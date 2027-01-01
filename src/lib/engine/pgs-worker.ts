import type { PgsDisplaySet } from './pgs'

import { createPgsPacketParser, parseSupFile } from './pgs'

type PgsWorkerRequest =
  | { type: 'load-sup', id: number, buffer: ArrayBuffer }
  | { type: 'push-packet', id: number, pts: number, buffer: ArrayBuffer }
  | { type: 'reset' }

type PgsWorkerResponse =
  | { type: 'display-sets', id: number, sets: PgsDisplaySet[] }
  | { type: 'display-set', id: number, set: PgsDisplaySet }

const parser = createPgsPacketParser()

const buffersOf = (sets: readonly PgsDisplaySet[]): Transferable[] => {
  const seen = new Set<ArrayBufferLike>()
  const out: Transferable[] = []
  for (const set of sets) {
    for (const comp of set.compositions) {
      const buf = comp.rgba.buffer
      if (buf instanceof ArrayBuffer && !seen.has(buf)) {
        seen.add(buf)
        out.push(buf)
      }
    }
  }
  return out
}

const send = (message: PgsWorkerResponse, transfer: Transferable[]) => {
  ;(globalThis as unknown as { postMessage: (msg: PgsWorkerResponse, transfer: Transferable[]) => void }).postMessage(message, transfer)
}

globalThis.addEventListener('message', (event: Event) => {
  const data = (event as MessageEvent<PgsWorkerRequest>).data
  if (!data || typeof data !== 'object') return
  if (data.type === 'load-sup') {
    const sets = parseSupFile(new Uint8Array(data.buffer))
    send({ type: 'display-sets', id: data.id, sets }, buffersOf(sets))
  } else if (data.type === 'push-packet') {
    const set = parser.pushPacket(data.pts, new Uint8Array(data.buffer))
    if (set) send({ type: 'display-set', id: data.id, set }, buffersOf([set]))
  } else if (data.type === 'reset') {
    parser.reset()
  }
})
