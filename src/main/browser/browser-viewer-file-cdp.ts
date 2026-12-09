import type { WebContents } from 'electron'
import { BrowserError } from './browser-error'
import { withTimeout } from './cdp-screenshot'
import { acquireElectronDebugger } from './electron-debugger-lease'
import { sendGuestCdpCommand } from './guest-cdp-command'
import { readRecord, readString } from './guest-frame-input-sessions'
import { interceptFileChooser, type OpenedFileChooser } from './guest-file-chooser-interception'

const PAGE_REPLY_TIMEOUT_MS = 2_000

type Point = { x: number; y: number }
export type BrowserViewerDropTarget = Point & { backendNodeId: number; frameId: string | null }

function send(
  guest: WebContents,
  method: string,
  params: Record<string, unknown>,
  sessionId?: string
): Promise<unknown> {
  return withTimeout(
    sendGuestCdpCommand(guest, method, params, sessionId),
    PAGE_REPLY_TIMEOUT_MS,
    'The page did not answer.'
  )
}

export async function readBrowserViewerDropTarget(
  guest: WebContents,
  point: Point
): Promise<BrowserViewerDropTarget> {
  const lease = acquireElectronDebugger(guest)
  try {
    const hit = await send(guest, 'DOM.getNodeForLocation', {
      x: Math.floor(point.x),
      y: Math.floor(point.y)
    })
    if (
      !hit ||
      typeof hit !== 'object' ||
      !('backendNodeId' in hit) ||
      typeof hit.backendNodeId !== 'number'
    ) {
      throw new BrowserError('browser_element_not_interactable', 'The file drop target is gone.')
    }
    const frameId = 'frameId' in hit && typeof hit.frameId === 'string' ? hit.frameId : null
    return { ...point, backendNodeId: hit.backendNodeId, frameId }
  } finally {
    lease.release()
  }
}

async function withoutNativeChooser(
  guest: WebContents,
  sessionId: string | undefined,
  run: () => Promise<void>
): Promise<void> {
  const lease = acquireElectronDebugger(guest)
  try {
    const chooser = await interceptFileChooser(guest, sessionId, { cancel: true })
    try {
      await run()
    } finally {
      await chooser.release()
    }
  } finally {
    lease.release()
  }
}

export async function deliverBrowserViewerDrop(
  guest: WebContents,
  target: BrowserViewerDropTarget,
  files: readonly string[],
  assertCurrent: () => void,
  handOff: () => void
): Promise<void> {
  const { x, y } = target
  const data = { items: [], files, dragOperationsMask: 1 }
  await withoutNativeChooser(guest, undefined, async () => {
    assertCurrent()
    const hit = await readBrowserViewerDropTarget(guest, { x, y })
    if (hit.backendNodeId !== target.backendNodeId || hit.frameId !== target.frameId) {
      throw new BrowserError('browser_element_not_interactable', 'The file drop target changed.')
    }
    let started = false
    try {
      assertCurrent()
      handOff()
      started = true
      await send(guest, 'Input.dispatchDragEvent', { type: 'dragEnter', x, y, data })
      assertCurrent()
      await send(guest, 'Input.dispatchDragEvent', { type: 'dragOver', x, y, data })
      assertCurrent()
      const drop = await readBrowserViewerDropTarget(guest, { x, y })
      if (drop.frameId !== target.frameId) {
        throw new BrowserError('browser_element_not_interactable', 'The file drop target changed.')
      }
      assertCurrent()
      await send(guest, 'Input.dispatchDragEvent', { type: 'drop', x, y, data })
    } catch (error) {
      if (started) {
        try {
          assertCurrent()
          await send(guest, 'Input.dispatchDragEvent', {
            type: 'dragCancel',
            x,
            y,
            data: { items: [], dragOperationsMask: 0 }
          })
        } catch {
          // A drag lost to navigation or page teardown no longer has a recipient.
        }
      }
      throw error
    }
  })
}

export async function settleBrowserViewerChooser(
  guest: WebContents,
  { backendNodeId, sessionId }: OpenedFileChooser,
  files: readonly string[] | null,
  assertCurrent: () => void,
  handOff?: () => void
): Promise<void> {
  if (backendNodeId === null || guest.isDestroyed()) {
    return
  }
  await withoutNativeChooser(guest, sessionId, async () => {
    assertCurrent()
    const node = await send(guest, 'DOM.resolveNode', { backendNodeId }, sessionId)
    const objectId = readString(readRecord(node, 'object'), 'objectId')
    if (!objectId) {
      throw new BrowserError('browser_element_not_interactable', 'The file picker is closed.')
    }
    try {
      assertCurrent()
      if (files) {
        handOff?.()
        await send(guest, 'DOM.setFileInputFiles', { files, objectId }, sessionId)
      } else {
        await send(
          guest,
          'Runtime.callFunctionOn',
          {
            objectId,
            functionDeclaration:
              "function () { this.dispatchEvent(new Event('cancel', { bubbles: true })) }"
          },
          sessionId
        )
      }
    } finally {
      void send(guest, 'Runtime.releaseObject', { objectId }, sessionId).catch(() => undefined)
    }
  })
}
