const webviews = new Map<string, Electron.WebviewTag>()
// Kept apart from the webviews: a pane reports its visibility before its guest registers.
const visibility = new Map<string, { visible: boolean; generation: number }>()
let nextGeneration = 0

// Why: hidden guests can still paint for automation or remote viewers.
const shownPages = new Set<string>()
const shownPageListeners = new Set<(pageId: string) => void>()

export function setBrowserGuestShown(pageId: string, shown: boolean): void {
  if (shown) {
    if (shownPages.has(pageId)) {
      return
    }
    shownPages.add(pageId)
  } else if (!shownPages.delete(pageId)) {
    return
  }
  for (const listener of shownPageListeners) {
    listener(pageId)
  }
}

export function isBrowserGuestShown(pageId: string): boolean {
  return shownPages.has(pageId)
}

export function onBrowserGuestShownChange(listener: (pageId: string) => void): () => void {
  shownPageListeners.add(listener)
  return () => {
    shownPageListeners.delete(listener)
  }
}

export function registerBrowserGuestActivity(pageId: string, webview: Electron.WebviewTag): void {
  webviews.set(pageId, webview)
  reportBrowserGuestVisibility(pageId)
}

export function unregisterBrowserGuestActivity(
  pageId: string,
  expected?: Electron.WebviewTag
): void {
  if (!expected || webviews.get(pageId) === expected) {
    webviews.delete(pageId)
  }
}

/** The page is gone from the store, not just its guest. */
export function forgetBrowserGuestVisibility(pageId: string): void {
  visibility.delete(pageId)
}

export function setBrowserGuestVisible(
  pageId: string,
  visible: boolean,
  expected?: Electron.WebviewTag
): void {
  if (expected && webviews.get(pageId) !== expected) {
    return
  }
  if (visibility.get(pageId)?.visible === visible) {
    return
  }
  visibility.set(pageId, { visible, generation: ++nextGeneration })
  reportBrowserGuestVisibility(pageId)
}

export function getBrowserGuestVisibility(
  pageId: string
): { webview: Electron.WebviewTag; visible: boolean; generation: number } | null {
  const webview = webviews.get(pageId)
  const state = visibility.get(pageId)
  return webview && state ? { webview, ...state } : null
}

/** Tells main what the pane decided; a guest without a native id yet is reported again once it registers. */
export function reportBrowserGuestVisibility(pageId: string): void {
  const entry = getBrowserGuestVisibility(pageId)
  if (!entry || typeof window === 'undefined') {
    return
  }
  try {
    window.api?.browser?.reportGuestVisibility?.({
      browserPageId: pageId,
      webContentsId: entry.webview.getWebContentsId(),
      generation: entry.generation,
      visible: entry.visible
    })
  } catch {
    // The guest is not attached yet.
  }
}

export function reportAllBrowserGuestVisibility(): void {
  for (const pageId of webviews.keys()) {
    reportBrowserGuestVisibility(pageId)
  }
}
