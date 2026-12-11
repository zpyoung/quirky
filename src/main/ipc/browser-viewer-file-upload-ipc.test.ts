import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserViewerFileUploadRequest } from '../../shared/browser-viewer-file-transfer'
import { setTrustedBrowserRendererWebContentsId } from './browser-renderer-trust'
import { registerBrowserViewerFileUpload } from './browser-viewer-file-upload-ipc'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  stream: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/not-used' },
  ipcMain: { handle: mocks.handle }
}))
vi.mock('../../shared/runtime-environment-store', () => ({
  resolveEnvironment: () => ({ id: 'host' })
}))
vi.mock('./runtime-environments/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: vi.fn()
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
  requestId: 'selection',
  fileIndex: 0,
  sourcePath: '/not-used/chosen.txt',
  expected: { byteLength: 1, inode: 2, deviceId: 3, modifiedAtMs: 4 }
}

beforeEach(() => {
  mocks.handle.mockReset()
  mocks.stream.mockReset()
  setTrustedBrowserRendererWebContentsId(trusted.id)
  registerBrowserViewerFileUpload()
})

afterEach(() => setTrustedBrowserRendererWebContentsId(null))

it.each([
  { sender: { ...trusted, id: 2 }, senderFrame: mainFrame },
  { sender: trusted, senderFrame: {} },
  { sender: trusted, senderFrame: null }
])('refuses file reads outside the trusted renderer main frame', async (event) => {
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler(event, request)).rejects.toThrow('Not authorized')
  expect(mocks.stream).not.toHaveBeenCalled()
})

it('propagates the local reader failure for the trusted main frame', async () => {
  mocks.stream.mockRejectedValue(new Error('File no longer matches selection'))
  const handler = mocks.handle.mock.calls[0][1]
  await expect(handler({ sender: trusted, senderFrame: mainFrame }, request)).rejects.toThrow(
    'File no longer matches selection'
  )
})
