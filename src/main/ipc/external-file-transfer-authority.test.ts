import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setTrustedBrowserRendererWebContentsId } from './browser-renderer-trust'
import {
  TRUSTED_RENDERER_ID,
  trustedRendererEvent,
  trustedRendererSender
} from './trusted-renderer-event.test-fixture'

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  stage: vi.fn(),
  stream: vi.fn(),
  attachmentUpload: vi.fn(),
  resolveEnvironment: vi.fn(),
  importOne: vi.fn(),
  resolveDestination: vi.fn(),
  resolveDropped: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: { handle: mocks.handle },
  app: { getPath: () => '/user-data' }
}))
vi.mock('./filesystem-runtime-upload-staging', () => ({
  stageOneSourceForRuntimeUpload: mocks.stage
}))
vi.mock('./runtime-upload-file-stream', () => ({ streamExternalFileToRuntime: mocks.stream }))
vi.mock('./runtime-upload-temp-sweep', () => ({
  sweepAbandonedRuntimeUploadTempPath: vi.fn()
}))
vi.mock('./agent-session-attachment-upload', () => ({
  uploadExternalPathsToAgentSessionAttachments: mocks.attachmentUpload
}))
vi.mock('../../shared/runtime-environment-store', () => ({
  resolveEnvironment: mocks.resolveEnvironment
}))
vi.mock('./filesystem-import-local', () => ({ importOneSource: mocks.importOne }))
vi.mock('./dropped-path-resolution', () => ({
  resolveLocalDroppedPathsForAgent: mocks.resolveDropped
}))
vi.mock('./local-file-access-resolution', () => ({
  resolveLocalRequestPath: mocks.resolveDestination,
  resolveLocalRenamePaths: vi.fn(),
  resolveDesktopAuthorizedPath: vi.fn()
}))

import { registerAgentSessionAttachmentUploadHandlers } from './agent-session-attachment-upload-ipc'
import { registerFilesystemMutationHandlers } from './filesystem-mutations'

const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()

const ARGS: Record<string, unknown> = {
  'fs:stageExternalPathsForRuntimeUpload': { sourcePaths: ['/dummy/chosen.txt'], filesOnly: true },
  'fs:uploadExternalFileToRuntime': {
    environmentId: 'env-1',
    sourceRootPath: '/dummy/chosen.txt',
    entryRelativePath: '',
    expected: { byteLength: 1, inode: 1, deviceId: 1, modifiedAtMs: 1 },
    worktree: 'wt-1',
    relativePath: '.chosen.txt.quirky-upload-x',
    expectedEnvironmentPairingRevision: 3,
    expectedEnvironmentRuntimeId: 'rt-1'
  },
  'fs:uploadPathsToAgentSessionAttachments': {
    environmentId: 'env-1',
    paths: ['/dummy/chosen.txt']
  },
  'fs:importExternalPaths': { sourcePaths: ['/dummy/chosen.txt'], destDir: '/dummy/destination' },
  'fs:resolveDroppedPathsForAgent': { paths: ['/dummy/chosen.txt'], worktreePath: '/dummy/wt' }
}
const CHANNELS = Object.keys(ARGS)

function untrustedEvents(): [string, unknown][] {
  const trusted = trustedRendererSender()
  const guest = Object.assign(trustedRendererSender(), { getType: () => 'webview' })
  const destroyed = Object.assign(trustedRendererSender(), { isDestroyed: () => true })
  const otherWindow = Object.assign(trustedRendererSender(), { id: TRUSTED_RENDERER_ID + 1 })
  return [
    ['another window', trustedRendererEvent(otherWindow)],
    ['a browser guest holding the trusted id', trustedRendererEvent(guest)],
    ['a destroyed renderer', trustedRendererEvent(destroyed)],
    ['a subframe of the trusted window', { sender: trusted, senderFrame: {} }],
    ['an event without a frame', { sender: trusted, senderFrame: null }]
  ]
}

function expectNoFileTouchingWork(): void {
  expect(mocks.stage).not.toHaveBeenCalled()
  expect(mocks.stream).not.toHaveBeenCalled()
  expect(mocks.attachmentUpload).not.toHaveBeenCalled()
  expect(mocks.resolveEnvironment).not.toHaveBeenCalled()
  expect(mocks.importOne).not.toHaveBeenCalled()
  expect(mocks.resolveDestination).not.toHaveBeenCalled()
  expect(mocks.resolveDropped).not.toHaveBeenCalled()
}

beforeEach(() => {
  handlers.clear()
  for (const mock of Object.values(mocks)) {
    mock.mockReset()
  }
  mocks.handle.mockImplementation((channel: string, handler: never) => {
    handlers.set(channel, handler)
  })
  mocks.resolveEnvironment.mockReturnValue({ id: 'env-1' })
  mocks.stage.mockResolvedValue({ status: 'skipped' })
  mocks.stream.mockResolvedValue({ byteLength: 1 })
  mocks.attachmentUpload.mockResolvedValue({ uploaded: [] })
  mocks.resolveDestination.mockResolvedValue('/dummy/destination')
  mocks.importOne.mockResolvedValue({ status: 'imported', destPath: '/dummy/destination/a.txt' })
  mocks.resolveDropped.mockReturnValue([])
  setTrustedBrowserRendererWebContentsId(TRUSTED_RENDERER_ID)
  registerFilesystemMutationHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only needs a Store-shaped value; the handlers under test never read it.
    { getRepos: () => [], getSettings: () => ({ workspaceDir: '/workspace' }) } as never
  )
  registerAgentSessionAttachmentUploadHandlers({ handle: mocks.handle })
})

afterEach(() => setTrustedBrowserRendererWebContentsId(null))

describe('shared external-path upload channels', () => {
  it.each(CHANNELS)('%s is registered', (channel) => {
    expect(handlers.has(channel)).toBe(true)
  })

  it.each(CHANNELS)('%s refuses every untrusted sender before any file work', async (channel) => {
    const handler = handlers.get(channel)!
    for (const [, event] of untrustedEvents()) {
      await expect(handler(event, ARGS[channel])).rejects.toThrow('Not authorized')
    }
    expectNoFileTouchingWork()
  })

  it.each(CHANNELS)('%s refuses everyone until the app window is registered', async (channel) => {
    setTrustedBrowserRendererWebContentsId(null)
    await expect(handlers.get(channel)!(trustedRendererEvent(), ARGS[channel])).rejects.toThrow(
      'Not authorized'
    )
    expectNoFileTouchingWork()
  })

  it.each(CHANNELS)('%s leaves no listener on a refused sender', async (channel) => {
    const sender = Object.assign(trustedRendererSender(), { id: TRUSTED_RENDERER_ID + 1 })
    await expect(
      handlers.get(channel)!(trustedRendererEvent(sender), ARGS[channel])
    ).rejects.toThrow('Not authorized')
    expect(sender.eventNames()).toEqual([])
  })

  it.each([
    ['fs:stageExternalPathsForRuntimeUpload', () => mocks.stage],
    ['fs:uploadExternalFileToRuntime', () => mocks.stream],
    ['fs:uploadPathsToAgentSessionAttachments', () => mocks.attachmentUpload],
    ['fs:importExternalPaths', () => mocks.importOne],
    ['fs:resolveDroppedPathsForAgent', () => mocks.resolveDropped]
  ])('%s still serves the registered app window’s main frame', async (channel, worker) => {
    await handlers.get(channel)!(trustedRendererEvent(), ARGS[channel])
    expect(worker()).toHaveBeenCalledTimes(1)
  })
})
