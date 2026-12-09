import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import { BROWSER_EXTENSION_SURFACE_CHANNEL } from '../../shared/browser-extension-surfaces'
import { dispatchExtensionAction } from '../browser/extensions/api-runtime/action-api'
import {
  recordExtensionTabActivation,
  snapshotExtensionTabs
} from '../browser/extensions/api-runtime/browser-tabs'
import { registerBrowserExtensionSurfaceHandlers } from './browser-extension-surface-ipc'

const native = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, raw: unknown) => unknown>(),
  pageIds: new Map<string, number>(),
  guests: new Map<number, unknown>(),
  windows: new Map<unknown, unknown>(),
  owners: new Map<unknown, unknown>()
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: (host: unknown) => native.windows.get(host),
    getFocusedWindow: () => undefined,
    getAllWindows: () => [...native.windows.values()]
  },
  webContents: { fromId: (id: number) => native.guests.get(id) },
  ipcMain: {
    removeHandler: (channel: string) => native.handlers.delete(channel),
    handle: (channel: string, handler: (event: unknown, raw: unknown) => unknown) =>
      native.handlers.set(channel, handler)
  },
  app: {}
}))
vi.mock('../browser/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: (pageId: string) => native.pageIds.get(pageId) ?? null,
    getWebContentsIdByTabId: () => native.pageIds
  }
}))
vi.mock('../browser/extensions/browser-extension-sessions', () => ({
  browserExtensionOwnerForSession: (session: unknown) => native.owners.get(session)
}))

beforeEach(() => {
  native.handlers.clear()
  native.pageIds.clear()
  native.guests.clear()
  native.windows.clear()
  native.owners.clear()
  registerBrowserExtensionSurfaceHandlers()
})

const id = 'abcdefghijklmnopabcdefghijklmnop'
const origin = `chrome-extension://${id}`

function fixture(tabId = 11, windowId = 21) {
  const pageId = `page-${tabId}`
  const extension: Electron.Extension = {
    id,
    name: 'Extension name',
    version: '1',
    path: `/${windowId}`,
    url: `${origin}/`,
    dynamicId: id,
    manifest: { action: { default_title: 'Manifest title', default_popup: '/popup.html' } }
  }
  const extensions = Object.assign(new EventEmitter(), {
    getExtension: (candidate: string) => (candidate === id ? extension : null)
  })
  // SAFETY: The fixture implements the Session members reached by the action and toolbar paths.
  const session = { extensions } as unknown as Electron.Session
  const host = {
    id: windowId,
    mainFrame: {},
    getType: () => 'window',
    isDestroyed: () => false,
    getURL: () => process.env.ELECTRON_RENDERER_URL ?? 'file:///app/index.html',
    send: vi.fn()
  }
  const visible = vi.fn(() => true)
  const guest = Object.assign(new EventEmitter(), {
    id: tabId,
    session,
    hostWebContents: host,
    isDestroyed: () => false,
    getType: () => 'webview',
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    isAudioMuted: () => false,
    getURL: () => 'about:blank',
    getTitle: () => 'Blank'
  })
  native.owners.set(session, {
    partition: `persist:${windowId}`,
    profile: { list: async () => [{ id, enabled: true }] }
  })
  native.guests.set(tabId, guest)
  native.pageIds.set(pageId, tabId)
  native.windows.set(host, {
    id: windowId,
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: visible,
    webContents: host
  })
  // SAFETY: The activation recorder uses the host only as an identity key.
  recordExtensionTabActivation(host as unknown as Electron.WebContents, pageId)
  const list = () =>
    native.handlers.get(BROWSER_EXTENSION_SURFACE_CHANNEL)?.(
      { sender: host, senderFrame: host.mainFrame },
      { kind: 'list', browserPageId: pageId }
    )
  const action = (method: string, ...args: unknown[]) =>
    dispatchExtensionAction(session, extension, { method: `action.${method}`, args }, () =>
      snapshotExtensionTabs(session)
    )
  return { list, action, host, guest, visible, tabId, windowId }
}

it('shows manifest and tab-local titles in the toolbar, using the name for an explicitly empty title', async () => {
  const target = fixture()
  expect(await target.list()).toMatchObject({ items: [{ id, title: 'Manifest title' }] })
  expect(await target.action('setTitle', { title: '', tabId: target.tabId })).toEqual({ ok: true })
  expect(await target.action('getTitle', { tabId: target.tabId })).toEqual({ ok: true, value: '' })
  expect(await target.list()).toMatchObject({ items: [{ id, title: 'Extension name' }] })
  await target.action('setPopup', { popup: '', tabId: target.tabId })
  expect(await target.list()).toEqual({ items: [] })
  target.guest.emit('did-navigate')
  expect(await target.list()).toMatchObject({
    items: [{ id, title: 'Manifest title', surfaces: ['popup'] }]
  })
})

it('never sends a popup grant to a different Session or a hidden owner window', async () => {
  const target = fixture()
  const foreign = fixture(12, 22)
  expect(await target.action('openPopup', { windowId: foreign.windowId })).toEqual({
    ok: false,
    error: `No window with id: ${foreign.windowId}.`
  })
  target.visible.mockReturnValue(false)
  expect(await target.action('openPopup', {})).toMatchObject({
    ok: false,
    error: expect.stringContaining('visible')
  })
  expect(target.host.send).not.toHaveBeenCalled()
  expect(foreign.host.send).not.toHaveBeenCalled()
})
