import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerComputerUsePermissionHandlers } from './computer-use-permissions'
import { setTrustedUIRendererWebContentsId } from './ui'

const { handlers, readStatus, openSetup, reset } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => unknown>(),
  readStatus: vi.fn(),
  openSetup: vi.fn(),
  reset: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown) => unknown) =>
      handlers.set(channel, handler)
  }
}))
vi.mock('../computer/macos-computer-use-permission-status-gate', () => ({
  computerUsePermissionStatusGate: { read: readStatus }
}))
vi.mock('../computer/macos-computer-use-permissions', () => ({
  openComputerUsePermissions: openSetup,
  resetComputerUsePermissions: reset
}))

afterEach(() => {
  handlers.clear()
  setTrustedUIRendererWebContentsId(null)
  vi.clearAllMocks()
})

describe('computer use permission IPC', () => {
  it.each(['getStatus', 'openSetup', 'reset'])(
    'rejects non-desktop requests to %s',
    async (operation) => {
      setTrustedUIRendererWebContentsId(17)
      registerComputerUsePermissionHandlers()
      const invoke = handlers.get(`computerUsePermissions:${operation}`)!
      const sender = { id: 17, mainFrame: {}, getType: () => 'window', isDestroyed: () => false }
      const foreign = { ...sender, id: 18 }

      for (const event of [
        { sender: foreign, senderFrame: foreign.mainFrame },
        { sender, senderFrame: {} },
        { sender, senderFrame: null }
      ]) {
        await expect(Promise.resolve().then(() => invoke(event))).rejects.toThrow('desktop window')
      }

      expect(readStatus).not.toHaveBeenCalled()
      expect(openSetup).not.toHaveBeenCalled()
      expect(reset).not.toHaveBeenCalled()
    }
  )
})
