import type { BrowserGrabCancelReason, BrowserGrabResult } from '../../shared/browser-grab-types'
import { buildGuestOverlayScript } from './grab-guest-script'
import { clampGrabPayload } from './browser-grab-payload'

type ActiveGrabOp = {
  opId: string
  settle: (result: BrowserGrabResult) => void
}

const GRAB_OP_TIMEOUT_MS = 120_000

export function subscribeToGrabDocumentEnd(
  guest: Electron.WebContents,
  finish: (reason: 'navigation' | 'evicted') => void
): () => void {
  const onNavigation = ({
    isMainFrame,
    isSameDocument
  }: Electron.WebContentsDidStartNavigationEventParams): void => {
    if (isMainFrame && !isSameDocument) {
      finish('navigation')
    }
  }
  const onDestroyed = (): void => finish('evicted')
  guest.on('did-start-navigation', onNavigation)
  guest.on('destroyed', onDestroyed)
  return () => {
    guest.off('did-start-navigation', onNavigation)
    guest.off('destroyed', onDestroyed)
  }
}

function readGrabResult(raw: unknown, opId: string): BrowserGrabResult {
  if (!raw || typeof raw !== 'object') {
    return { opId, kind: 'cancelled', reason: 'user' }
  }
  if (
    ('__quirkyCancelled' in raw && raw.__quirkyCancelled === true) ||
    ('message' in raw &&
      raw.message === 'cancelled' &&
      !('page' in raw || 'target' in raw || 'payload' in raw))
  ) {
    return { opId, kind: 'cancelled', reason: 'user' }
  }
  const context = '__quirkyContextMenu' in raw && raw.__quirkyContextMenu === true
  const additive = '__quirkyAdditive' in raw && raw.__quirkyAdditive === true
  const payload = clampGrabPayload((context || additive) && 'payload' in raw ? raw.payload : raw)
  if (!payload) {
    return { opId, kind: 'error', reason: 'Guest returned invalid payload structure' }
  }
  if (context) {
    return { opId, kind: 'context-selected', payload }
  }
  return additive
    ? { opId, kind: 'selected', payload, additive }
    : { opId, kind: 'selected', payload }
}

export class BrowserGrabSessionController {
  private readonly activeGrabOps = new Map<string, ActiveGrabOp>()

  hasActiveGrabOp(browserTabId: string): boolean {
    return this.activeGrabOps.has(browserTabId)
  }

  cancelGrabOp(browserTabId: string, reason: BrowserGrabCancelReason, opId?: string): void {
    const op = this.activeGrabOps.get(browserTabId)
    if (op && (opId === undefined || op.opId === opId)) {
      op.settle({ opId: op.opId, kind: 'cancelled', reason })
    }
  }

  cancelAll(reason: BrowserGrabCancelReason): void {
    for (const browserTabId of this.activeGrabOps.keys()) {
      this.cancelGrabOp(browserTabId, reason)
    }
  }

  awaitGrabSelection(
    browserTabId: string,
    opId: string,
    guest: Electron.WebContents,
    signal?: AbortSignal,
    pickerId?: string
  ): Promise<BrowserGrabResult> {
    if (signal?.aborted) {
      return Promise.resolve({ opId, kind: 'cancelled', reason: 'user' })
    }
    this.cancelGrabOp(browserTabId, 'user')
    const { promise, resolve } = Promise.withResolvers<BrowserGrabResult>()
    const op: ActiveGrabOp = {
      opId,
      settle: (result) => {
        if (this.activeGrabOps.get(browserTabId) !== op) {
          return
        }
        this.activeGrabOps.delete(browserTabId)
        clearTimeout(timer)
        unsubscribe()
        signal?.removeEventListener('abort', abort)
        resolve(result)
      }
    }
    const cancel = (reason: BrowserGrabCancelReason): void =>
      op.settle({ opId, kind: 'cancelled', reason })
    const abort = (): void => cancel('user')
    const timer = setTimeout(() => cancel('timeout'), GRAB_OP_TIMEOUT_MS)
    timer.unref?.()
    const unsubscribe = subscribeToGrabDocumentEnd(guest, cancel)
    this.activeGrabOps.set(browserTabId, op)
    signal?.addEventListener('abort', abort, { once: true })

    void (async () => {
      try {
        const raw: unknown = await guest.executeJavaScript(
          buildGuestOverlayScript('awaitClick', { pickerId })
        )
        op.settle(readGrabResult(raw, opId))
      } catch (err) {
        const message =
          err && typeof err === 'object' && 'message' in err && typeof err.message === 'string'
            ? err.message
            : 'Selection failed'
        if (message.includes('cancelled')) {
          cancel('user')
        } else {
          op.settle({ opId, kind: 'error', reason: message })
        }
      }
    })()
    return promise
  }
}
