import type { WebContents } from 'electron'
import { redactKagiSessionToken } from '../../shared/browser-url'
import type { BrowserScreencastPointer } from '../../shared/runtime-browser-contracts'

type PointerListeners = {
  pointer: BrowserScreencastPointer
  listeners: Set<(pointer: BrowserScreencastPointer) => void>
  stop: () => void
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
      listeners: new Set(),
      stop: () => {
        if (!guest.isDestroyed()) {
          guest.off('cursor-changed', onCursor)
          guest.off('update-target-url', onUrl)
          guest.off('did-navigate', clear)
          guest.off('render-process-gone', clear)
        }
      }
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
    const onCursor = (_event: Electron.Event, cursor: string): void =>
      update(cursor, followed.pointer.targetUrl)
    const onUrl = (_event: Electron.Event, url: string): void =>
      update(followed.pointer.cursor, redactKagiSessionToken(url).slice(0, 4096))
    const clear = (): void => update('pointer', '')
    guest.on('cursor-changed', onCursor)
    guest.on('update-target-url', onUrl)
    guest.on('did-navigate', clear)
    guest.on('render-process-gone', clear)
    guests.set(guest, followed)
    state = followed
  }
  const { pointer, listeners, stop } = state
  listeners.add(listener)
  listener(pointer)
  return () => {
    listeners.delete(listener)
    if (!listeners.size && guests.get(guest)?.listeners === listeners) {
      guests.delete(guest)
      stop()
    }
  }
}
