import { BrowserWindow, webContents, type Session, type WebContents } from 'electron'
import { browserManager } from '../../browser-manager'
import { forgetExtensionTabActions } from './action-api'
import type { ExtensionTab, ExtensionTabSnapshot } from './tabs-api'
import { extensionPageIdForTabId, extensionTabIdForPage } from './extension-tab-identities'
import {
  discardedExtensionTabs,
  extensionTabLayoutRow,
  recordLiveExtensionTabLayout
} from './browser-extension-tab-layout'

let activation = 0
const activePages = new WeakMap<
  WebContents,
  { pageId: string; activation: number; selection: number }
>()
const observedActionTabs = new WeakSet<WebContents>()

export function recordExtensionTabActivation(host: WebContents, pageId: string): void {
  // The renderer may announce selection before the webview registers. Only the registered
  // page and its exact native host and Session are consulted when a worker reads it.
  const previous = activePages.get(host)
  const order = ++activation
  activePages.set(host, {
    pageId,
    activation: order,
    selection: previous?.pageId === pageId ? previous.selection : order
  })
}

export function getActiveExtensionPageId(host: WebContents): string | undefined {
  return activePages.get(host)?.pageId
}

export function getExtensionPageSelection(host: WebContents): number | undefined {
  return activePages.get(host)?.selection
}

export function extensionTabIdForGuest(session: Session, guestId: number): number {
  const pageId = browserManager.getTabIdForWebContentsId(guestId)
  if (!pageId || browserManager.getGuestWebContentsId(pageId) !== guestId) {
    return -1
  }
  const guest = webContents.fromId(guestId)
  return guest && !guest.isDestroyed() && guest.session === session && guest.getType() === 'webview'
    ? extensionTabIdForPage(session, pageId, guestId)
    : -1
}

export function isExtensionTabLive(session: Session, tabId: number): boolean {
  const pageId = extensionPageIdForTabId(session, tabId)
  const guestId = pageId ? browserManager.getGuestWebContentsId(pageId) : null
  return guestId !== null && extensionTabIdForGuest(session, guestId) === tabId
}

export function snapshotExtensionTabs(session: Session): ExtensionTabSnapshot {
  const tabs: ExtensionTab[] = []
  const windows = new Map<number, number>()
  const focused = BrowserWindow.getFocusedWindow()?.id
  let currentWindowId: number | null = null
  let lastActivation = -1
  let hasTrustedOrder = false
  for (const [pageId, id] of browserManager.getWebContentsIdByTabId()) {
    const guest = webContents.fromId(id)
    if (
      !guest ||
      guest.isDestroyed() ||
      guest.session !== session ||
      guest.getType() !== 'webview'
    ) {
      continue
    }
    const host = guest.hostWebContents
    if (!host) {
      continue
    }
    const window = BrowserWindow.fromWebContents(host)
    if (!window || window.isDestroyed()) {
      continue
    }
    if (!observedActionTabs.has(guest)) {
      observedActionTabs.add(guest)
      guest.on('did-navigate', () => forgetExtensionTabActions(guest))
    }
    const windowId = window.id
    const fallbackIndex = windows.get(windowId) ?? 0
    windows.set(windowId, fallbackIndex + 1)
    const layout = extensionTabLayoutRow(host, pageId)
    if (layout) {
      hasTrustedOrder = true
      recordLiveExtensionTabLayout(host, pageId, session)
    }
    const selected = activePages.get(host)
    const active = selected?.pageId === pageId
    // Never fall back to an active tab or a window that has only another profile's tabs.
    if (windowId === focused) {
      currentWindowId = windowId
    } else if (
      currentWindowId === null ||
      (currentWindowId !== focused && active && selected.activation > lastActivation)
    ) {
      currentWindowId = windowId
      if (active) {
        lastActivation = selected.activation
      }
    }
    tabs.push({
      id: extensionTabIdForPage(session, pageId, id),
      pageId,
      windowId,
      index: layout?.index ?? fallbackIndex,
      active,
      status: guest.isLoadingMainFrame() ? 'loading' : 'complete',
      audible: guest.isCurrentlyAudible(),
      muted: guest.isAudioMuted(),
      contents: guest,
      guest
    })
  }
  for (const tab of discardedExtensionTabs(session)) {
    hasTrustedOrder = true
    tabs.push(tab)
    if (tab.windowId === focused || currentWindowId === null) {
      currentWindowId = tab.windowId
    }
  }
  if (hasTrustedOrder) {
    tabs.sort((left, right) => left.windowId - right.windowId || left.index - right.index)
  }
  return { tabs, currentWindowId }
}
