import type { WebContents } from 'electron'
import type { AgentBrowserBridge } from './agent-browser-bridge'
import { readBrowserGuestDiscardBlock } from './browser-guest-discard-protection'
import { rendererPublicationThrottle } from '../window/renderer-publication-throttle'
import {
  readBrowserMemorySaverPolicy,
  type BrowserMemorySaverGlobalSettings
} from '../../shared/browser-memory-saver'

/** Serve pages follow Settings > Browser > Memory Saver: its switch and its idle hours; 0 keeps every page. */
export function memorySaverIdleMs(settings: BrowserMemorySaverGlobalSettings | undefined): number {
  const policy = readBrowserMemorySaverPolicy(settings)
  return policy.enabled ? policy.idleMs : 0
}

/** Freeing would retarget page-less commands to another page, drop the agent's request routes or
 * HAR capture, an attached debugger (an open dialog), or what desktop Memory Saver keeps (typed
 * form input, sound, a capture in progress, a load in flight). */
export function mustKeepOffscreenPage(
  browserPageId: string,
  contents: WebContents,
  bridge: Pick<AgentBrowserBridge, 'isRoutedPage' | 'holdsPageNetworkState'> | null
): boolean {
  return (
    bridge?.isRoutedPage(browserPageId) === true ||
    bridge?.holdsPageNetworkState(browserPageId) === true ||
    readBrowserGuestDiscardBlock(contents, { devToolsActive: false }) !== null
  )
}

const SETTING_RECHECK_MS = 60 * 60_000

/** Fires once a page has gone the idle time without a command, capture or viewer lease. */
export class OffscreenPageIdleClock {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly untracks = new Map<string, () => void>()

  // The idle time is read whenever a timer fires, so turning Memory Saver off or changing its
  // hours applies to pages already idle; while it is off, pages recheck the setting hourly.
  constructor(
    private readonly idleMs: () => number,
    private readonly now: () => number = Date.now
  ) {}

  track(browserPageId: string, contents: WebContents, onIdle: () => void): void {
    this.untrack(browserPageId)
    let idleSince = this.now()
    const arm = (): void => {
      this.clear(browserPageId)
      if (rendererPublicationThrottle.isLeased(contents)) {
        return
      }
      const idleMs = this.idleMs()
      const remaining = idleMs > 0 ? idleSince + idleMs - this.now() : SETTING_RECHECK_MS
      if (idleMs > 0 && remaining <= 0) {
        onIdle()
        return
      }
      const timer = setTimeout(() => {
        this.timers.delete(browserPageId)
        arm()
      }, remaining)
      timer.unref?.()
      this.timers.set(browserPageId, timer)
    }
    const stopObserving = rendererPublicationThrottle.observe(contents, (leased) => {
      if (leased) {
        this.clear(browserPageId)
      } else {
        idleSince = this.now()
        arm()
      }
    })
    const navigated = (): void => {
      idleSince = this.now()
      arm()
    }
    contents.on('did-navigate', navigated)
    this.untracks.set(browserPageId, () => {
      stopObserving()
      this.clear(browserPageId)
      if (!contents.isDestroyed()) {
        contents.off('did-navigate', navigated)
      }
    })
    arm()
  }

  /** Starts the idle time over, as when a page that could not be freed is checked again. */
  restart(browserPageId: string, contents: WebContents, onIdle: () => void): void {
    this.track(browserPageId, contents, onIdle)
  }

  untrack(browserPageId: string): void {
    this.untracks.get(browserPageId)?.()
    this.untracks.delete(browserPageId)
  }

  private clear(browserPageId: string): void {
    clearTimeout(this.timers.get(browserPageId))
    this.timers.delete(browserPageId)
  }
}

export type OffscreenFreedPage = {
  worktreeId: string
  entries: Electron.NavigationEntry[]
  index: number
}
