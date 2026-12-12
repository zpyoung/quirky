import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_VIEWER_FILES_CLIENT_CAPABILITY } from '../../../../shared/browser-runtime-capabilities'
import type { RpcContext } from '../core'

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(async () => ({ requestId: 'drop-request' })),
  begin: vi.fn(async () => {}),
  write: vi.fn(async () => {}),
  finish: vi.fn(async () => {})
}))

vi.mock('../../../browser/browser-viewer-files', () => ({
  prepareBrowserViewerDrop: mocks.prepare,
  beginBrowserViewerFiles: mocks.begin,
  writeBrowserViewerFile: mocks.write,
  finishBrowserViewerFiles: mocks.finish
}))

import { BROWSER_VIEWER_FILE_METHODS } from './browser-viewer-files'

const PARAMS: Record<string, unknown> = {
  'browser.dropFiles.prepare': {
    subscriptionId: 'subscription',
    page: 'page',
    expectUrl: 'https://upload.example.test/',
    x: 1,
    y: 1
  },
  'browser.viewerFiles.begin': {
    requestId: '8f9d6b0a-2f71-4a55-93a1-75a3d8f8d0c1',
    files: [{ filename: 'a.txt', byteLength: 1 }]
  },
  'browser.viewerFiles.write': {
    requestId: '8f9d6b0a-2f71-4a55-93a1-75a3d8f8d0c1',
    fileIndex: 0,
    offset: 0,
    contentBase64: 'Zg=='
  },
  'browser.viewerFiles.finish': {
    requestId: '8f9d6b0a-2f71-4a55-93a1-75a3d8f8d0c1',
    accept: true
  }
}
const OPERATION_FOR: Record<string, ReturnType<typeof vi.fn>> = {
  'browser.dropFiles.prepare': mocks.prepare,
  'browser.viewerFiles.begin': mocks.begin,
  'browser.viewerFiles.write': mocks.write,
  'browser.viewerFiles.finish': mocks.finish
}

const DESKTOP_VIEWER = {
  caller: { kind: 'paired-device', deviceId: 'desktop-a' },
  clientKind: 'runtime',
  clientCapabilities: [BROWSER_VIEWER_FILES_CLIENT_CAPABILITY]
} as const
const REFUSED: Partial<RpcContext>[] = [
  { clientKind: 'runtime', clientCapabilities: DESKTOP_VIEWER.clientCapabilities },
  { caller: { kind: 'local-cli' }, clientCapabilities: DESKTOP_VIEWER.clientCapabilities },
  {
    caller: { kind: 'desktop' },
    clientKind: 'runtime',
    clientCapabilities: DESKTOP_VIEWER.clientCapabilities
  },
  {
    caller: { kind: 'avatar', sessionId: 'avatar-1' },
    clientCapabilities: DESKTOP_VIEWER.clientCapabilities
  },
  {
    caller: DESKTOP_VIEWER.caller,
    clientKind: 'mobile',
    clientCapabilities: DESKTOP_VIEWER.clientCapabilities
  },
  { caller: DESKTOP_VIEWER.caller, clientKind: 'runtime' }
]

function call(name: string, context: Partial<RpcContext>): Promise<unknown> {
  const method = BROWSER_VIEWER_FILE_METHODS.find((entry) => entry.name === name)
  if (!method) {
    throw new Error(`${name} is not registered`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the caller identity and runtime id.
  const handler = method.handler as (params: unknown, context: RpcContext) => Promise<unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers under test use no other runtime members.
  const runtime = { getRuntimeId: () => 'runtime-1' } as RpcContext['runtime']
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the context carries the identity fields the guard reads.
  return handler(PARAMS[name], { runtime, ...context } as RpcContext)
}

describe('browser viewer file RPC methods', () => {
  beforeEach(() => {
    for (const operation of Object.values(OPERATION_FOR)) {
      operation.mockClear()
    }
  })

  it.each(Object.keys(PARAMS))(
    '%s refuses callers other than an opted-in paired desktop',
    async (name) => {
      for (const context of REFUSED) {
        await expect(call(name, context)).rejects.toMatchObject({
          code: 'browser_command_unavailable'
        })
      }
      expect(OPERATION_FOR[name]).not.toHaveBeenCalled()
    }
  )

  it.each(Object.keys(PARAMS))(
    '%s acts for the paired desktop that made the call',
    async (name) => {
      await call(name, DESKTOP_VIEWER)
      expect(OPERATION_FOR[name]).toHaveBeenCalledExactlyOnceWith('desktop-a', PARAMS[name])
    }
  )
})
