import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserViewerFileUploadRequest } from '../../shared/browser-viewer-file-transfer'
import { setTrustedBrowserRendererWebContentsId } from './browser-renderer-trust'
import { registerBrowserViewerFileUpload } from './browser-viewer-file-upload-ipc'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  stream: vi.fn(),
  resolveEnvironment: vi.fn(),
  callRuntime: vi.fn(),
  manuallyDisconnected: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/not-used' },
  ipcMain: { handle: mocks.handle }
}))
vi.mock('../../shared/runtime-environment-store', () => ({
  resolveEnvironment: mocks.resolveEnvironment
}))
vi.mock('./runtime-environments/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: mocks.callRuntime
}))
vi.mock('./runtime-environments/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: mocks.manuallyDisconnected,
  RUNTIME_MANUALLY_DISCONNECTED_MESSAGE: 'Runtime is disconnected.'
}))
vi.mock('./runtime-upload-file-stream', () => ({ streamExternalFileSlices: mocks.stream }))

const mainFrame = {}
const trusted = {
  id: 1,
  getType: () => 'window',
  isDestroyed: () => false,
  mainFrame,
  once: vi.fn(),
  removeListener: vi.fn()
}
const request: BrowserViewerFileUploadRequest = {
  environmentId: 'host',
  expectedEnvironmentRuntimeId: 'runtime',
  expectedEnvironmentPairingRevision: 7,
  requestId: 'selection',
  fileIndex: 0,
  sourcePath: '/not-used/chosen.txt',
  expected: { byteLength: 1, inode: 2, deviceId: 3, modifiedAtMs: 4 }
}
const trustedEvent = { sender: trusted, senderFrame: mainFrame }

beforeEach(() => {
  mocks.handle.mockReset()
  mocks.stream.mockReset()
  mocks.callRuntime.mockReset().mockResolvedValue({ ok: true })
  mocks.resolveEnvironment.mockReset().mockReturnValue({ id: 'host' })
  mocks.manuallyDisconnected.mockReset().mockReturnValue(false)
  trusted.once.mockReset()
  setTrustedBrowserRendererWebContentsId(trusted.id)
  registerBrowserViewerFileUpload()
})

afterEach(() => setTrustedBrowserRendererWebContentsId(null))

function expectNothingTouched(): void {
  expect(mocks.resolveEnvironment).not.toHaveBeenCalled()
  expect(mocks.stream).not.toHaveBeenCalled()
  expect(mocks.callRuntime).not.toHaveBeenCalled()
  expect(trusted.once).not.toHaveBeenCalled()
}

it.each([
  ['another renderer', { sender: { ...trusted, id: 2 }, senderFrame: mainFrame }],
  [
    'a browser guest holding the trusted id',
    {
      sender: { ...trusted, getType: () => 'webview' },
      senderFrame: mainFrame
    }
  ],
  [
    'a destroyed renderer',
    {
      sender: { ...trusted, isDestroyed: () => true },
      senderFrame: mainFrame
    }
  ],
  ['a subframe of the trusted renderer', { sender: trusted, senderFrame: {} }],
  ['an event without a frame', { sender: trusted, senderFrame: null }]
])('refuses file reads from %s before any file or runtime work', async (_name, event) => {
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler(event, request)).rejects.toThrow('Not authorized')
  expectNothingTouched()
})

it('refuses every sender until the main window is registered as trusted', async () => {
  setTrustedBrowserRendererWebContentsId(null)
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler(trustedEvent, request)).rejects.toThrow('Not authorized')
  expectNothingTouched()
})

it.each([
  ['a relative path', { ...request, sourcePath: 'chosen.txt' }],
  ['no paired runtime id', { ...request, expectedEnvironmentRuntimeId: '' }]
])('refuses %s before resolving the environment', async (_name, args) => {
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler(trustedEvent, args)).rejects.toThrow('staged local file')
  expectNothingTouched()
})

it('propagates the local reader failure for the trusted main frame', async () => {
  mocks.stream.mockRejectedValue(new Error('File no longer matches selection'))
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler(trustedEvent, request)).rejects.toThrow('File no longer matches selection')
})

it('sends each slice only to the runtime and pairing the selection was staged for', async () => {
  mocks.stream.mockImplementation(async ({ writeSlice }) => {
    await writeSlice('Zg==', 0)
  })
  const handler = mocks.handle.mock.calls[0][1]
  await handler(trustedEvent, request)
  expect(mocks.stream).toHaveBeenCalledWith(
    expect.objectContaining({ sourceRootPath: '/not-used/chosen.txt', expected: request.expected })
  )
  expect(mocks.callRuntime).toHaveBeenCalledExactlyOnceWith(
    '/not-used',
    'host',
    'browser.viewerFiles.write',
    { requestId: 'selection', fileIndex: 0, offset: 0, contentBase64: 'Zg==' },
    15_000,
    7,
    undefined,
    { signal: expect.any(AbortSignal), expectedEnvironmentRuntimeId: 'runtime' }
  )
})

it('writes nothing once the environment is manually disconnected', async () => {
  mocks.manuallyDisconnected.mockReturnValue(true)
  mocks.stream.mockImplementation(async ({ writeSlice }) => {
    await writeSlice('Zg==', 0)
  })
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler(trustedEvent, request)).rejects.toThrow('Runtime is disconnected.')
  expect(mocks.callRuntime).not.toHaveBeenCalled()
})

it('surfaces the runtime refusing a slice', async () => {
  mocks.callRuntime.mockResolvedValue({ ok: false, error: { message: 'Not your upload.' } })
  mocks.stream.mockImplementation(async ({ writeSlice }) => {
    await writeSlice('Zg==', 0)
  })
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler(trustedEvent, request)).rejects.toThrow('Not your upload.')
})
