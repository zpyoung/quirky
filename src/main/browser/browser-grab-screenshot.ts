import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import { isValidBrowserGrabRect } from '../../shared/browser-annotation-viewport-report'
import type { BrowserCleanPageCapture } from '../../shared/browser-grab-clean-capture'
import type { BrowserGrabRect, BrowserGrabScreenshot } from '../../shared/browser-grab-types'
import { GRAB_BUDGET } from '../../shared/browser-grab-types'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { subscribeToGrabDocumentEnd } from './browser-grab-session-controller'
import { buildGuestOverlayScript } from './grab-guest-script'
import { captureOffscreenPage } from './offscreen-page-viewport-capture-gate'

const CAPTURE_TIMEOUT_MS = 10_000
const CAPTURE_WORLD_ID = 1208
const OVERLAY_SELECTOR = '#__quirky-grab-host, [data-quirky-browser-annotation-overlay]'

type SelectionCapture = { pickerId: string; selectionId: string }
type GrabSnapshot = BrowserGrabRect & { viewportWidth: number }

async function captureGrabImage(
  guest: Electron.WebContents,
  clean: boolean,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<Electron.NativeImage | null> {
  if (guest.isDestroyed() || !isCurrent()) {
    return null
  }
  const hideOverlays = `(async () => {
    if (${clean} && document.getElementById('__quirky-grab-host')) return false;
    window.__quirkyHiddenGrabOverlays = Array.from(document.querySelectorAll(${JSON.stringify(OVERLAY_SELECTOR)}),
      node => [node, node.style.getPropertyValue('display'), node.style.getPropertyPriority('display')]);
    for (const [node] of window.__quirkyHiddenGrabOverlays) node.style.setProperty('display', 'none', 'important');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`
  const restoreOverlays = `(() => {
    for (const [node, value, priority] of window.__quirkyHiddenGrabOverlays ?? []) {
      if (node.style.display === 'none') node.style.setProperty('display', value, priority);
    }
    delete window.__quirkyHiddenGrabOverlays;
  })()`
  try {
    const deadline = signal ? 0 : Date.now() + CAPTURE_TIMEOUT_MS
    const wait = <T>(operation: Promise<T>, fallback: T): Promise<T> =>
      signal
        ? waitForPromiseWithSignal(operation, signal)
        : withTimeout(operation, Math.max(1, deadline - Date.now()), fallback)
    const hidden = await wait(
      guest.executeJavaScriptInIsolatedWorld(CAPTURE_WORLD_ID, [{ code: hideOverlays }]),
      false
    )
    if (hidden !== true || !isCurrent() || guest.isDestroyed()) {
      return null
    }
    const image = await wait<Electron.NativeImage | null>(
      captureOffscreenPage(
        guest,
        () =>
          isCurrent() ? guest.capturePage(undefined, { stayHidden: true }) : Promise.resolve(null),
        { native: true, signal }
      ),
      null
    )
    return isCurrent() && image && !image.isEmpty() ? image : null
  } finally {
    if (!guest.isDestroyed()) {
      await withTimeout(
        guest.executeJavaScriptInIsolatedWorld(CAPTURE_WORLD_ID, [{ code: restoreOverlays }]),
        500,
        undefined
      )
    }
  }
}

export async function captureCleanDocumentPage(
  guest: Electron.WebContents,
  isCurrent: () => boolean,
  signal: AbortSignal,
  maxDataUrlLength?: number
): Promise<BrowserCleanPageCapture | null> {
  try {
    const image = await captureGrabImage(guest, true, isCurrent, signal)
    if (!image || !isCurrent()) {
      return null
    }
    const size = image.getSize()
    if (maxDataUrlLength === undefined) {
      return { dataUrl: image.toDataURL(), ...size }
    }
    const jpegPrefix = 'data:image/jpeg;base64,'
    const jpeg = image.toJPEG(85)
    if (Math.ceil(jpeg.byteLength / 3) * 4 + jpegPrefix.length > maxDataUrlLength) {
      return null
    }
    return { dataUrl: jpegPrefix + jpeg.toString('base64'), ...size }
  } catch {
    return null
  }
}

async function readGrabSnapshot(
  guest: Electron.WebContents,
  selection: SelectionCapture
): Promise<GrabSnapshot | null> {
  const raw: unknown = await guest.executeJavaScript(buildGuestOverlayScript('snapshot', selection))
  if (!isValidBrowserGrabRect(raw) || !('viewportWidth' in raw)) {
    return null
  }
  const { x, y, width, height, viewportWidth } = raw
  return typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
    ? { x, y, width, height, viewportWidth }
    : null
}

export async function captureSelectionScreenshot(
  rect: BrowserGrabRect,
  guest: Electron.WebContents,
  selection?: SelectionCapture,
  isCurrent: () => boolean = () => true
): Promise<BrowserGrabScreenshot | null> {
  let sameDocument = true
  const unsubscribe = subscribeToGrabDocumentEnd(guest, () => {
    sameDocument = false
  })
  const canCapture = (): boolean => sameDocument && isCurrent()
  try {
    let snapshot: GrabSnapshot | null
    if (selection) {
      snapshot = await readGrabSnapshot(guest, selection)
    } else {
      if (!isValidBrowserGrabRect(rect)) {
        return null
      }
      const viewportWidth: unknown = await guest.executeJavaScript('window.innerWidth')
      snapshot =
        typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
          ? { ...rect, viewportWidth }
          : null
    }
    if (!snapshot || !canCapture()) {
      return null
    }

    const image = await captureGrabImage(guest, false, canCapture)
    if (!image || !canCapture()) {
      return null
    }
    if (selection) {
      const current = await readGrabSnapshot(guest, selection)
      if (
        !canCapture() ||
        !current ||
        current.x !== snapshot.x ||
        current.y !== snapshot.y ||
        current.width !== snapshot.width ||
        current.height !== snapshot.height ||
        current.viewportWidth !== snapshot.viewportWidth
      ) {
        return null
      }
    }

    const bitmap = image.getSize()
    const scale = bitmap.width / snapshot.viewportWidth
    const x = Math.max(0, Math.round(snapshot.x * scale))
    const y = Math.max(0, Math.round(snapshot.y * scale))
    const width = Math.min(bitmap.width, Math.round((snapshot.x + snapshot.width) * scale)) - x
    const height = Math.min(bitmap.height, Math.round((snapshot.y + snapshot.height) * scale)) - y
    if (width <= 0 || height <= 0) {
      return null
    }

    const png = image.crop({ x, y, width, height }).toPNG()
    return png.byteLength > GRAB_BUDGET.screenshotMaxBytes
      ? null
      : {
          mimeType: 'image/png',
          dataUrl: `data:image/png;base64,${png.toString('base64')}`,
          width: Math.round(width / scale),
          height: Math.round(height / scale)
        }
  } catch {
    return null
  } finally {
    unsubscribe()
  }
}
