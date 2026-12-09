import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  installBrowserWindowCloseGuard,
  PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL
} from './browser-window-close-installation'
import { BROWSER_GUEST_WINDOW_CLOSE_CHANNEL } from '../shared/browser-guest-window-close'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../shared/browser-guest-link-chord-click'
import { PRELOAD_BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from './browser/links/browser-guest-link-chord-click-report'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../shared/browser-guest-noopener-navigation'
import { PRELOAD_BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from './browser/links/browser-guest-noopener-navigation-report'
import { BROWSER_SHARED_WORKER_POISONED_CHANNEL } from '../shared/browser-guest-shared-worker-guard'
import { PRELOAD_BROWSER_SHARED_WORKER_POISONED_CHANNEL } from './browser/workers/browser-guest-shared-worker-guard'

describe('browser window close preload', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('replaces the native close with a non-replaceable request to Quirky', () => {
    const nativeClose = vi.fn()
    const requestClose = vi.fn()
    vi.stubGlobal('window', { close: nativeClose })

    installBrowserWindowCloseGuard(requestClose)

    expect(window.close()).toBeUndefined()
    expect(nativeClose).not.toHaveBeenCalled()
    expect(requestClose).toHaveBeenCalledTimes(1)
    expect(Reflect.set(window, 'close', nativeClose)).toBe(false)
  })

  it('sends on the channel the renderer listens on', () => {
    expect(PRELOAD_BROWSER_GUEST_WINDOW_CLOSE_CHANNEL).toBe(BROWSER_GUEST_WINDOW_CLOSE_CHANNEL)
  })

  it('reports link chords on the channel main listens on', () => {
    expect(PRELOAD_BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL).toBe(
      BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL
    )
  })

  it('uses the shared channels for noopener reports and SharedWorker guard notices', () => {
    expect(PRELOAD_BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL).toBe(
      BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL
    )
    expect(PRELOAD_BROWSER_SHARED_WORKER_POISONED_CHANNEL).toBe(
      BROWSER_SHARED_WORKER_POISONED_CHANNEL
    )
  })
})
