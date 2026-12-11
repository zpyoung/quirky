import { expect, it, vi } from 'vitest'

const contents = vi.hoisted(() => new Map<number, unknown>())
const registration = vi.hoisted(() => new Map<string, number>())
const focus = vi.hoisted(() => ({ id: 4 }))
vi.mock('electron', () => ({
  BrowserWindow: {
    getFocusedWindow: () => focus,
    getAllWindows: () => [],
    fromWebContents: (owner: { id: number }) => ({ id: owner.id, isDestroyed: () => false })
  },
  webContents: { fromId: (id: number) => contents.get(id) }
}))
vi.mock('../../browser-manager', () => ({
  browserManager: { getWebContentsIdByTabId: () => registration }
}))

import { recordExtensionTabActivation, snapshotExtensionTabs } from './browser-tabs'

it('only measures registered visible tab surfaces in the exact Session, using per-host selection', () => {
  // SAFETY: these Electron fakes are opaque identity values to the snapshot and activation APIs.
  const primary = {} as Electron.Session
  const other = {} as Electron.Session
  const host = { id: 4 } as Electron.WebContents
  const secondHost = { id: 7 } as Electron.WebContents
  function guest(
    session: Electron.Session,
    hostWebContents: Electron.WebContents,
    type = 'webview'
  ) {
    return {
      session,
      hostWebContents,
      getType: () => type,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      on: vi.fn(),
      isCurrentlyAudible: () => false,
      isAudioMuted: () => false
    }
  }
  contents.set(11, guest(primary, host))
  contents.set(12, guest(other, host))
  contents.set(13, guest(primary, secondHost))
  contents.set(14, guest(primary, host)) // not registered (e.g. an action popup)
  contents.set(15, guest(primary, host, 'window')) // auxiliary or offscreen surface
  contents.set(16, guest(primary, host))
  registration.set('one', 11)
  registration.set('two', 12)
  registration.set('three', 13)
  registration.set('five', 15)
  registration.set('six', 16)
  recordExtensionTabActivation(host, 'two')
  recordExtensionTabActivation(secondHost, 'three')
  expect(snapshotExtensionTabs(primary)).toMatchObject({
    currentWindowId: 4,
    tabs: [
      { id: 11, active: false, windowId: 4, index: 0 },
      { id: 13, active: true, windowId: 7, index: 0 },
      { id: 16, active: false, windowId: 4, index: 1 }
    ]
  })
  expect(snapshotExtensionTabs(other)).toMatchObject({
    currentWindowId: 4,
    tabs: [{ id: 12, active: true, index: 0 }]
  })
  focus.id = 99
  expect(snapshotExtensionTabs(primary).currentWindowId).toBe(7)
  expect(snapshotExtensionTabs(other).currentWindowId).toBe(4)

  const replacement = guest(primary, host)
  contents.set(17, replacement)
  registration.set('one', 17)
  const remounted = snapshotExtensionTabs(primary).tabs.find((tab) => tab.id === 11)
  expect(remounted?.guest).toBe(replacement)
  expect(snapshotExtensionTabs(primary).tabs.some((tab) => tab.id === 17)).toBe(false)
})
