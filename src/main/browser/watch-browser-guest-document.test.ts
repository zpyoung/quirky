import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { watchBrowserGuestDocument } from './watch-browser-guest-document'
import type { BrowserGuestDocumentEvent } from '../../shared/browser-guest-document-event'
import { BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX } from '../../shared/browser-annotation-viewport-bridge'

function createGuest(loadingMainFrame = false) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The watch uses only the emitter and the three stubbed methods.
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: () => loadingMainFrame,
    getURL: () => 'https://example.com/initial'
  }) as EventEmitter & Electron.WebContents
}

describe('watchBrowserGuestDocument', () => {
  it('reports initial readiness and only resets for a new main-frame document', async () => {
    const guest = createGuest(true)
    const events: BrowserGuestDocumentEvent[] = []
    const controller = new AbortController()
    const watch = watchBrowserGuestDocument(
      guest,
      (event) => events.push(event),
      controller.signal,
      () => true
    )

    guest.emit('did-stop-loading')
    guest.emit('did-start-navigation', { isSameDocument: false, isMainFrame: false })
    guest.emit('did-start-navigation', { isSameDocument: true, isMainFrame: true })
    guest.emit('did-start-navigation', { isSameDocument: false, isMainFrame: true })
    controller.abort()
    await watch

    expect(events).toEqual([
      { type: 'navigated', url: 'https://example.com/initial' },
      { type: 'domReady' },
      { type: 'documentStart' }
    ])
    expect(guest.eventNames()).toEqual([])
  })

  it('ends the watch instead of forwarding a queued viewport report from a replaced guest', async () => {
    vi.useFakeTimers()
    try {
      const guest = createGuest()
      const events: BrowserGuestDocumentEvent[] = []
      let isCurrent = true
      const watch = watchBrowserGuestDocument(
        guest,
        (event) => events.push(event),
        undefined,
        () => isCurrent
      )

      guest.emit('console-message', {
        message: `${BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX}{}`
      })
      isCurrent = false
      vi.runOnlyPendingTimers()
      await watch

      expect(events).toEqual([
        { type: 'navigated', url: 'https://example.com/initial' },
        { type: 'domReady' },
        { type: 'end' }
      ])
      expect(guest.eventNames()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})
