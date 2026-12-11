import { randomUUID } from 'node:crypto'
import { BrowserWindow, ipcMain, type Session, type WebContents } from 'electron'
import {
  BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL,
  browserExtensionTabLayout,
  type BrowserExtensionTabMutation,
  type BrowserExtensionTabMutationReply,
  type BrowserExtensionTabRow
} from '../../../../shared/browser-extension-tab-layout'
import { isTrustedBrowserMainFrame } from '../../../ipc/browser-renderer-trust'
import { forgetExtensionTabPage } from './extension-tab-identities'
import type { ExtensionTab } from './tabs-api'

type RendererLayout = {
  frame: Electron.WebFrameMain
  rows: Map<string, BrowserExtensionTabRow & { index: number }>
  sessions: Map<string, Session>
  discarded: Map<string, { session: Session; tab: ExtensionTab }>
}
const layouts = new WeakMap<WebContents, RendererLayout>()
const mutations = new Map<
  string,
  {
    renderer: WebContents
    frame: Electron.WebFrameMain
    admit: () => boolean
    expiresAt: number
    admitted: boolean
    finish: (applied: boolean) => void
  }
>()
const MUTATION_TIMEOUT_MS = 5_000
const MAX_OUTSTANDING_MUTATIONS = 32

type Mutation = BrowserExtensionTabMutation extends infer Request
  ? Request extends { requestId: string }
    ? Omit<Request, 'requestId' | 'expiresAt'>
    : never
  : never

function currentLayout(renderer: WebContents): RendererLayout | undefined {
  const layout = layouts.get(renderer)
  return layout && !renderer.isDestroyed() && renderer.mainFrame === layout.frame
    ? layout
    : undefined
}

export function extensionTabLayoutRow(renderer: WebContents, pageId: string) {
  return currentLayout(renderer)?.rows.get(pageId)
}

export function extensionTabStripPageIds(
  renderer: WebContents,
  anchor: BrowserExtensionTabRow
): string[] {
  const pages: string[] = []
  for (const row of currentLayout(renderer)?.rows.values() ?? []) {
    if (row.groupId === anchor.groupId && row.worktreeId === anchor.worktreeId) {
      pages.push(row.pageId)
    }
  }
  return pages
}

export function recordLiveExtensionTabLayout(
  renderer: WebContents,
  pageId: string,
  session: Session
): void {
  const layout = currentLayout(renderer)
  if (!layout?.rows.has(pageId)) {
    return
  }
  layout.discarded.delete(pageId)
  const previous = layout.sessions.get(pageId)
  if (previous && previous !== session) {
    forgetExtensionTabPage(previous, pageId)
  }
  layout.sessions.set(pageId, session)
}

export function rememberDiscardedExtensionTab(
  renderer: WebContents,
  pageId: string,
  session: Session,
  tab: ExtensionTab
): void {
  const layout = currentLayout(renderer)
  if (layout?.rows.has(pageId)) {
    layout.discarded.set(pageId, { session, tab })
  }
}

export function* discardedExtensionTabs(session: Session): IterableIterator<ExtensionTab> {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    const layout = currentLayout(window.webContents)
    if (!layout) {
      continue
    }
    for (const [pageId, record] of layout.discarded) {
      const row = layout.rows.get(pageId)
      if (record.session === session && row) {
        yield { ...record.tab, index: row.index }
      }
    }
  }
}

export function requestExtensionTabMutation(
  renderer: WebContents,
  request: Mutation,
  admit: () => boolean
): Promise<boolean> {
  const layout = currentLayout(renderer)
  if (!layout || mutations.size >= MAX_OUTSTANDING_MUTATIONS || !admit()) {
    return Promise.resolve(false)
  }
  const requestId = randomUUID()
  const expiresAt = Date.now() + MUTATION_TIMEOUT_MS
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const finish = (applied: boolean): void => {
    clearTimeout(timer)
    mutations.delete(requestId)
    resolve(applied)
  }
  const timer = setTimeout(() => finish(false), MUTATION_TIMEOUT_MS)
  timer.unref()
  mutations.set(requestId, {
    renderer,
    frame: layout.frame,
    admit,
    expiresAt,
    admitted: false,
    finish
  })
  try {
    renderer.send(BROWSER_EXTENSION_TAB_MUTATION_CHANNEL, { ...request, requestId, expiresAt })
  } catch {
    finish(false)
  }
  return promise
}

export function registerExtensionTabLayoutHandlers(): void {
  ipcMain.removeAllListeners(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL)
  ipcMain.on(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, (event, input: unknown) => {
    if (!isTrustedBrowserMainFrame(event) || !event.senderFrame) {
      return
    }
    const parsed = browserExtensionTabLayout.safeParse(input)
    if (!parsed.success) {
      return
    }
    const rows = new Map(parsed.data.map((row, index) => [row.pageId, { ...row, index }]))
    if (rows.size !== parsed.data.length) {
      return
    }
    const previous = layouts.get(event.sender)
    const sessions = previous?.sessions ?? new Map<string, Session>()
    const discarded =
      previous?.discarded ?? new Map<string, { session: Session; tab: ExtensionTab }>()
    for (const [pageId, session] of sessions) {
      if (!rows.has(pageId)) {
        forgetExtensionTabPage(session, pageId)
        sessions.delete(pageId)
        discarded.delete(pageId)
      }
    }
    layouts.set(event.sender, { frame: event.senderFrame, rows, sessions, discarded })
  })
  ipcMain.removeHandler(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL)
  ipcMain.handle(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, (event, requestId: unknown) => {
    const pending = typeof requestId === 'string' ? mutations.get(requestId) : undefined
    if (
      !pending ||
      pending.admitted ||
      !isTrustedBrowserMainFrame(event) ||
      event.sender !== pending.renderer ||
      event.senderFrame !== pending.frame ||
      Date.now() >= pending.expiresAt ||
      !pending.admit()
    ) {
      return false
    }
    pending.admitted = true
    return true
  })
  ipcMain.removeAllListeners(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL)
  ipcMain.on(
    BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL,
    (event, reply: BrowserExtensionTabMutationReply) => {
      const pending =
        typeof reply?.requestId === 'string' ? mutations.get(reply.requestId) : undefined
      if (
        !pending ||
        !isTrustedBrowserMainFrame(event) ||
        event.sender !== pending.renderer ||
        event.senderFrame !== pending.frame
      ) {
        return
      }
      pending.finish(pending.admitted && reply.applied === true)
    }
  )
}
