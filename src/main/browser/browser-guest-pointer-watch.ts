import type { WebContents } from 'electron'
import { redactKagiSessionToken } from '../../shared/browser-url'
import type { BrowserScreencastPointer } from '../../shared/runtime-browser-contracts'

type PointerListeners = {
  pointer: BrowserScreencastPointer
  listeners: Set<(pointer: BrowserScreencastPointer) => void>
}

const guests = new WeakMap<WebContents, PointerListeners>()

export function watchGuestPointer(
  guest: WebContents,
  listener: (pointer: BrowserScreencastPointer) => void
): () => void {
  let state = guests.get(guest)
  if (!state) {
    const followed: PointerListeners = {
      pointer: { cursor: 'pointer', targetUrl: '' },
      listeners: new Set()
    }
    const update = (cursor: string, targetUrl: string): void => {
      if (followed.pointer.cursor === cursor && followed.pointer.targetUrl === targetUrl) {
        return
      }
      followed.pointer = { cursor, targetUrl }
      for (const receive of followed.listeners) {
        receive(followed.pointer)
      }
    }
    guest.on('cursor-changed', (_event, cursor) => update(cursor, followed.pointer.targetUrl))
    guest.on('update-target-url', (_event, url) =>
      update(
        followed.pointer.cursor,
        followed.listeners.size ? redactKagiSessionToken(url).slice(0, 4096) : ''
      )
    )
    guest.on('render-process-gone', () => update('pointer', ''))
    guests.set(guest, followed)
    state = followed
  }
  const { pointer, listeners } = state
  listeners.add(listener)
  listener(pointer)
  return () => {
    listeners.delete(listener)
  }
}
