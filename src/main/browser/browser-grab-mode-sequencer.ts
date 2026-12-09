import { browserManager } from './browser-manager'
import type { BrowserSetGrabModeResult } from '../../shared/browser-grab-types'

const grabModeIntentByPageId = new Map<string, symbol>()
const grabModeOperationByPageId = new Map<string, Promise<void>>()

function queueGrabModeOperation(
  browserPageId: string,
  operation: () => Promise<BrowserSetGrabModeResult>
): Promise<BrowserSetGrabModeResult> {
  const previous = grabModeOperationByPageId.get(browserPageId) ?? Promise.resolve()
  const result = previous.then(operation)
  const completion = result.then(
    () => {},
    () => {}
  )
  grabModeOperationByPageId.set(browserPageId, completion)
  return result.finally(() => {
    if (grabModeOperationByPageId.get(browserPageId) === completion) {
      grabModeOperationByPageId.delete(browserPageId)
    }
  })
}

export function resetGrabModeState(): void {
  grabModeIntentByPageId.clear()
  // Retired registrations must not leave chains blocking new operations.
  grabModeOperationByPageId.clear()
}

export function disposeGrabModeStateForPage(browserPageId: string): void {
  grabModeIntentByPageId.delete(browserPageId)
  // Reused page IDs must not queue behind destroyed guests.
  grabModeOperationByPageId.delete(browserPageId)
}

export async function setBrowserGrabMode(
  browserPageId: string,
  enabled: boolean,
  resolveGuest: () => Electron.WebContents | null,
  waitForGuest?: () => Promise<void>
): Promise<BrowserSetGrabModeResult> {
  const intent = Symbol()
  grabModeIntentByPageId.set(browserPageId, intent)
  const isCurrentIntent = (): boolean => grabModeIntentByPageId.get(browserPageId) === intent
  try {
    if (!resolveGuest()) {
      if (!enabled) {
        return { ok: true }
      }
      if (!waitForGuest) {
        return { ok: false, reason: 'not-ready' }
      }
      await waitForGuest()
      if (!isCurrentIntent()) {
        return { ok: true }
      }
      if (!resolveGuest()) {
        return { ok: false, reason: 'not-ready' }
      }
    }
    return await queueGrabModeOperation(browserPageId, async () => {
      if (!isCurrentIntent()) {
        return { ok: true }
      }
      const guest = resolveGuest()
      if (!guest) {
        return enabled ? { ok: false, reason: 'not-ready' } : { ok: true }
      }
      const success = await browserManager.setGrabMode(browserPageId, enabled, guest)
      if (!isCurrentIntent()) {
        return { ok: true }
      }
      return success ? { ok: true } : { ok: false, reason: 'injection-failed' }
    })
  } finally {
    if (isCurrentIntent()) {
      grabModeIntentByPageId.delete(browserPageId)
    }
  }
}
