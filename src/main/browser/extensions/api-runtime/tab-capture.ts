import { z } from 'zod'
import { readBrowserGuestSemanticVisibility } from '../../browser-guest-visibility-state'
import { isBrowserNetworkUrl } from './chromium-pattern'
import type { ExtensionTabSnapshot } from './tabs-api'
import type { ExtensionActionGesture } from './worker-events'

const options = z
  .strictObject({
    format: z.enum(['jpeg', 'png']).optional(),
    quality: z.number().int().min(0).max(100).optional()
  })
  .nullish()
const window = z.number().int().min(-2).nullable()
const args = z.union([
  z.tuple([]),
  z.tuple([options]),
  z.tuple([window]),
  z.tuple([window, options])
])
const MAX_CAPTURE_PIXELS = 16_000_000
const MAX_CAPTURE_BYTES = 12 * 1024 * 1024
const documentByGuest = new WeakMap<Electron.WebContents, { revision: number }>()

/** The click belongs to the document present at the native input, not the one current on delivery. */
export function bindVisibleExtensionCaptureDocument(
  guest: Electron.WebContents
): (() => boolean) | undefined {
  if (
    readBrowserGuestSemanticVisibility(guest) !== true ||
    guest.isDestroyed() ||
    guest.isLoadingMainFrame()
  ) {
    return undefined
  }
  const frame = guest.mainFrame
  const url = frame.url
  if (!URL.canParse(url) || !isBrowserNetworkUrl(new URL(url))) {
    return undefined
  }
  let epoch = documentByGuest.get(guest)
  if (!epoch) {
    const document = { revision: 0 }
    guest.on('did-start-navigation', ({ isMainFrame }) => {
      if (isMainFrame) {
        document.revision++
      }
    })
    documentByGuest.set(guest, document)
    epoch = document
  }
  const current = epoch
  const revision = current.revision
  return () =>
    current.revision === revision &&
    !guest.isDestroyed() &&
    !frame.isDestroyed() &&
    guest.mainFrame === frame &&
    frame.url === url &&
    readBrowserGuestSemanticVisibility(guest) === true
}

export async function captureVisibleExtensionTab(
  rawArgs: unknown,
  session: object,
  readTabs: () => ExtensionTabSnapshot,
  authorized: () => boolean,
  takeGesture: () => ExtensionActionGesture | undefined
): Promise<{ ok: true; value: string } | { ok: false; error: string }> {
  const parsed = args.safeParse(rawArgs)
  if (!parsed.success) {
    return { ok: false, error: 'Invalid captureVisibleTab arguments' }
  }
  const [first, second] = parsed.data
  const windowId = typeof first === 'number' ? first : null
  const image = typeof first === 'object' && first !== null ? first : second
  const gesture = takeGesture()
  const readTarget = (): Electron.WebContents | undefined => {
    if (
      !authorized() ||
      !gesture ||
      !gesture.current() ||
      !gesture.captureCurrent?.() ||
      gesture.expires < Date.now()
    ) {
      return undefined
    }
    const snapshot = readTabs()
    if (
      (windowId == null || windowId === -2 ? snapshot.currentWindowId : windowId) !==
      gesture.windowId
    ) {
      return undefined
    }
    const target = snapshot.tabs.find(
      (tab) => tab.id === gesture.id && tab.windowId === gesture.windowId && tab.active
    )
    const guest = target?.guest
    return guest &&
      guest === gesture.contents &&
      !guest.isDestroyed() &&
      guest.getType() === 'webview' &&
      guest.session === session &&
      readBrowserGuestSemanticVisibility(guest) === true
      ? guest
      : undefined
  }
  const refused = {
    ok: false,
    error: 'captureVisibleTab requires a user action on this visible browser tab'
  } as const
  const guest = readTarget()
  if (!guest) {
    return refused
  }
  const pixels = await guest.capturePage(undefined, { stayHidden: true, stayAwake: false })
  if (readTarget() !== guest || pixels.isEmpty()) {
    return refused
  }
  const size = pixels.getSize()
  if (size.width * size.height > MAX_CAPTURE_PIXELS) {
    return { ok: false, error: 'Browser capture exceeds the image limit' }
  }
  const jpeg = image?.format !== 'png'
  const bytes = jpeg ? pixels.toJPEG(image?.quality ?? 90) : pixels.toPNG()
  if (bytes.byteLength > MAX_CAPTURE_BYTES) {
    return { ok: false, error: 'Browser capture exceeds the image limit' }
  }
  return {
    ok: true,
    value: `data:image/${jpeg ? 'jpeg' : 'png'};base64,${bytes.toString('base64')}`
  }
}
