import {
  isWebviewDragPassthroughActive,
  registerWebviewDragPassthroughSurface
} from './host-guest/webview-drag-passthrough'
import { registerBrowserClientPagePositionSync } from './browser-client-page-position-driver'
import type { BrowserClientPageRendererIdentity as RendererPageIdentity } from '../../../../shared/browser-client-page-renderer-protocol'
import type { BrowserClientRetainedRendererPage as RetainedPage } from './browser-client-page-retained-state'

export type BrowserClientPageVisibleAttachment = {
  webview: Electron.WebviewTag
  nextMetadataRevision(): number
  detach(): void
}

export function findBrowserClientRetainedPageForAttachment(
  pages: Map<string, RetainedPage>,
  identity: Pick<RendererPageIdentity, 'browserPageId' | 'pageHostGeneration'>
): RetainedPage | undefined {
  for (const page of pages.values()) {
    if (
      page.identity.browserPageId === identity.browserPageId &&
      page.identity.pageHostGeneration === identity.pageHostGeneration
    ) {
      return page
    }
  }
  return undefined
}

// Why newest: a profile switch keeps the old generation attached until its retire arrives.
export function findNewestAttachedBrowserClientRetainedPage(
  pages: Map<string, RetainedPage>,
  browserPageId: string
): RetainedPage | null {
  let newest: RetainedPage | null = null
  for (const page of pages.values()) {
    if (
      page.status === 'attached' &&
      page.identity.browserPageId === browserPageId &&
      (!newest || page.identity.pageHostGeneration > newest.identity.pageHostGeneration)
    ) {
      newest = page
    }
  }
  return newest
}

export function attachBrowserClientRetainedPage(
  page: RetainedPage | undefined,
  pages: Map<string, RetainedPage>,
  container: HTMLElement
): BrowserClientPageVisibleAttachment {
  if (!page || page.status !== 'attached') {
    throw new Error('browser_client_page_renderer_visible_page_unavailable')
  }
  if (page.visibleAttachment) {
    throw new Error('browser_client_page_renderer_visible_page_claimed')
  }
  if (!page.host.parentElement) {
    throw new Error('browser_client_page_renderer_retained_host_unavailable')
  }
  const stopTrackingViewport = showRetainedHost(page.host, container)
  const attachment = { container, stopTrackingViewport }
  page.visibleAttachment = attachment
  let detached = false
  return {
    webview: page.webview,
    nextMetadataRevision: () => {
      if (
        detached ||
        pages.get(page.key) !== page ||
        page.status !== 'attached' ||
        page.visibleAttachment !== attachment
      ) {
        throw new Error('browser_client_page_renderer_visible_page_detached')
      }
      if (page.metadataRevision >= Number.MAX_SAFE_INTEGER) {
        throw new Error('browser_client_page_metadata_revision_exhausted')
      }
      page.metadataRevision += 1
      return page.metadataRevision
    },
    detach: () => {
      if (detached) {
        return
      }
      detached = true
      stopTrackingViewport()
      if (
        pages.get(page.key) === page &&
        page.status === 'attached' &&
        page.visibleAttachment === attachment
      ) {
        page.visibleAttachment = null
        hideRetainedHost(page.host)
      }
    }
  }
}

/** The retained host's click-through state is derived, never saved and restored: it is the
 *  only writer of the property, and a drag spanning a hide/show would otherwise put back a
 *  value captured under the opposite visibility. */
function applyRetainedHostPointerEvents(
  host: HTMLDivElement,
  visible: boolean,
  dragPassthrough: boolean
): void {
  host.style.pointerEvents = visible && !dragPassthrough ? 'auto' : 'none'
}

/** Enrols a retained host in the shared guest passthrough set, so a drag reaches the document
 *  through this body-level overlay the way it already does through local pane guests. A host
 *  enrolled mid-drag needs no settling: it is created hidden, and its show derives the state. */
export function enrolRetainedHostDragPassthrough(page: RetainedPage): () => void {
  return registerWebviewDragPassthroughSurface((passthrough) => {
    applyRetainedHostPointerEvents(page.host, page.visibleAttachment !== null, passthrough)
  })
}

function showRetainedHost(host: HTMLDivElement, container: HTMLElement): () => void {
  host.inert = false
  host.removeAttribute('aria-hidden')
  applyRetainedHostPointerEvents(host, true, isWebviewDragPassthroughActive())
  const scroller = container.closest('[data-browser-page-scroller]')
  let appliedBounds = ''
  const syncViewport = (): void => {
    const bounds = container.getBoundingClientRect()
    const clip = scroller?.getBoundingClientRect()
    const top = clip ? Math.max(0, clip.top - bounds.top) : 0
    const right = clip ? Math.max(0, bounds.right - clip.right) : 0
    const bottom = clip ? Math.max(0, bounds.bottom - clip.bottom) : 0
    const left = clip ? Math.max(0, clip.left - bounds.left) : 0
    const clipPath =
      top || right || bottom || left ? `inset(${top}px ${right}px ${bottom}px ${left}px)` : ''
    const next = `${bounds.left}|${bounds.top}|${bounds.width}|${bounds.height}|${clipPath}`
    if (next === appliedBounds) {
      return
    }
    appliedBounds = next
    Object.assign(host.style, {
      left: `${bounds.left}px`,
      top: `${bounds.top}px`,
      width: `${bounds.width}px`,
      height: `${bounds.height}px`,
      clipPath
    })
  }
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncViewport)
  observer?.observe(container)
  window.addEventListener('resize', syncViewport)
  window.addEventListener('scroll', syncViewport, true)
  // Why: a pane can MOVE without resizing (tab dragged across an even split, sidebar toggles),
  // which fires no resize/scroll event — the overlay would keep painting at the old pane's rect.
  // The per-frame re-read is shared with every other shown host by the position driver.
  const releasePositionSync = registerBrowserClientPagePositionSync(syncViewport)
  syncViewport()
  // Idempotent: the registry releases a page it tears down, and the pane's own detach follows.
  let stopped = false
  return () => {
    if (stopped) {
      return
    }
    stopped = true
    releasePositionSync()
    observer?.disconnect()
    window.removeEventListener('resize', syncViewport)
    window.removeEventListener('scroll', syncViewport, true)
  }
}

function hideRetainedHost(host: HTMLDivElement): void {
  host.inert = true
  host.setAttribute('aria-hidden', 'true')
  Object.assign(host.style, {
    left: '-10000px',
    top: '0',
    width: '1px',
    height: '1px',
    clipPath: '',
    pointerEvents: 'none'
  })
}
