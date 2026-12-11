import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setTrustedBrowserRendererWebContentsId } from './browser-renderer-trust'
import { registerStreamedExternalAppApproval } from './browser-streamed-external-app-approval'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  dialog: vi.fn(),
  open: vi.fn(),
  focused: vi.fn(() => true)
}))

vi.mock('electron', () => ({
  app: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
    removeHandler: (channel: string) => mocks.handlers.delete(channel)
  },
  BrowserWindow: { fromWebContents: () => ({ isVisible: () => true, isFocused: mocks.focused }) },
  dialog: { showMessageBox: mocks.dialog },
  shell: { openExternal: mocks.open }
}))

const mainFrame = {}
const sender = {
  id: 7,
  isDestroyed: () => false,
  getType: () => 'window',
  mainFrame,
  once: vi.fn(),
  removeListener: vi.fn()
}
const trusted = { sender, senderFrame: mainFrame }
const url = 'mailto:friend@example.test'

function invoke(channel: string, event: unknown, ...args: unknown[]): Promise<unknown> {
  const handle = mocks.handlers.get(`browser:${channel}`)
  if (!handle) {
    throw new Error(`Missing browser handler: ${channel}`)
  }
  return Promise.resolve(handle(event, ...args))
}

beforeEach(() => {
  mocks.dialog.mockReset().mockResolvedValue({ response: 1 })
  mocks.open.mockReset().mockResolvedValue(undefined)
  mocks.focused.mockReturnValue(true)
  setTrustedBrowserRendererWebContentsId(sender.id)
  registerStreamedExternalAppApproval()
})

afterEach(() => setTrustedBrowserRendererWebContentsId(null))

it('opens only the natively approved URL, once and from the same main frame', async () => {
  await expect(invoke('openStreamedExternalAppLink', trusted, url)).resolves.toBe(false)
  const token = await invoke('confirmStreamedExternalAppLink', trusted, 'request-a', url, null)
  expect(typeof token).toBe('string')
  expect(mocks.open).not.toHaveBeenCalled()
  await expect(
    invoke('openStreamedExternalAppLink', { ...trusted, senderFrame: {} }, token)
  ).resolves.toBe(false)
  await expect(invoke('openStreamedExternalAppLink', trusted, token)).resolves.toBe(true)
  await expect(invoke('openStreamedExternalAppLink', trusted, token)).resolves.toBe(false)
  expect(mocks.open.mock.calls).toEqual([[url]])
})

it('does not show the dialog to a subframe, in the background, or for a non-app link', async () => {
  await expect(
    invoke('confirmStreamedExternalAppLink', { ...trusted, senderFrame: {} }, 'a', url, null)
  ).resolves.toBeNull()
  await expect(
    invoke('confirmStreamedExternalAppLink', trusted, 'b', 'https://example.test', null)
  ).resolves.toBeNull()
  mocks.focused.mockReturnValue(false)
  await expect(
    invoke('confirmStreamedExternalAppLink', trusted, 'c', url, null)
  ).resolves.toBeNull()
  expect(mocks.dialog).not.toHaveBeenCalled()
})

it('cannot grant approval if the host dismisses a pending prompt', async () => {
  const dialog = Promise.withResolvers<{ response: number }>()
  mocks.dialog.mockReturnValueOnce(dialog.promise)
  const pending = invoke('confirmStreamedExternalAppLink', trusted, 'request-c', url, null)
  await invoke('cancelStreamedExternalAppConfirmation', trusted, 'request-c')
  expect(mocks.dialog.mock.calls[0][1].signal.aborted).toBe(true)
  dialog.resolve({ response: 1 })
  await expect(pending).resolves.toBeNull()
  expect(mocks.open).not.toHaveBeenCalled()
})
