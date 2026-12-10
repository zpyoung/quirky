import type { BrowserPageZoomCommand } from '../../../../../shared/browser-page-zoom'

export type { BrowserPageZoomCommand } from '../../../../../shared/browser-page-zoom'

export const QUIRKY_BROWSER_PAGE_ZOOM_EVENT = 'quirky:browser-page-zoom'

/** Zoom chords that land in Quirky's own window while a browser pane holds focus. */
export function dispatchBrowserPageZoom(command: BrowserPageZoomCommand): void {
  window.dispatchEvent(new CustomEvent(QUIRKY_BROWSER_PAGE_ZOOM_EVENT, { detail: command }))
}

export function addBrowserPageZoomEventListener(
  callback: (command: BrowserPageZoomCommand) => void
): () => void {
  const listener = (event: Event): void => {
    if (event instanceof CustomEvent) {
      callback(event.detail)
    }
  }
  window.addEventListener(QUIRKY_BROWSER_PAGE_ZOOM_EVENT, listener)
  return () => window.removeEventListener(QUIRKY_BROWSER_PAGE_ZOOM_EVENT, listener)
}
