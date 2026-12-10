import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getState: vi.fn(),
  subscribe: vi.fn(),
  create: vi.fn(),
  move: vi.fn(),
  call: vi.fn()
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: mocks.getState, subscribe: mocks.subscribe }
}))
vi.mock('@/runtime/web-runtime-browser-creation', () => ({
  createWebRuntimeSessionBrowserTab: mocks.create
}))
vi.mock('@/runtime/web-runtime-session-tab-move', () => ({ moveWebRuntimeSessionTab: mocks.move }))
vi.mock('@/runtime/web-runtime-session-environment', () => ({
  captureRuntimeEnvironmentCall: () => mocks.call,
  captureWebSessionIntentOwner: () => ({ pairingRevision: 7 }),
  matchesWebSessionIntentOwner: () => true
}))
vi.mock('@/runtime/web-session-tabs-sync/tracking-mappings', () => ({
  resolveHostSessionGroupIdForWebSessionTab: () => 'host-group'
}))
vi.mock('@/runtime/browser-client-host-identity', () => ({
  readBrowserClientHostId: () => 'this-desktop'
}))

import { moveBrowserPageAcrossDevices } from './browser-page-device-move'

const environmentId = 'pair'
const worktreeId = 'workspace'
const source = { id: 'page-source', url: 'https://example.com/source', loading: false }
const destination = { id: 'page-dest', url: source.url, loading: false }
const sourceHandle = {
  environmentId,
  remotePageId: 'remote-source',
  placement: { kind: 'client', browserHostClientId: 'this-desktop', browserHostGeneration: 1 }
}
const destinationHandle = {
  environmentId,
  remotePageId: 'remote-dest',
  placement: { kind: 'server' }
}

function snapshot(hasDestination = false, page = source) {
  return {
    browserPagesByWorkspace: { source: [page], dest: hasDestination ? [destination] : [] },
    browserTabsByWorktree: {
      [worktreeId]: [{ id: 'source' }, ...(hasDestination ? [{ id: 'dest' }] : [])]
    },
    remoteBrowserPageHandlesByPageId: {
      [source.id]: sourceHandle,
      ...(hasDestination ? { [destination.id]: destinationHandle } : {})
    },
    unifiedTabsByWorktree: {
      [worktreeId]: [
        { contentType: 'browser', entityId: 'source', id: 'tab-source', groupId: 'group' },
        ...(hasDestination
          ? [{ contentType: 'browser', entityId: 'dest', id: 'tab-dest', groupId: 'group' }]
          : [])
      ]
    },
    groupsByWorktree: {
      [worktreeId]: [
        { id: 'group', tabOrder: hasDestination ? ['tab-source', 'tab-dest'] : ['tab-source'] }
      ]
    }
  }
}

const moveToServer = () =>
  moveBrowserPageAcrossDevices({
    browserPageId: source.id,
    worktreeId,
    environmentId,
    destination: 'server'
  })

describe('moving a paired browser page to the server', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getState.mockReturnValue(snapshot())
    mocks.subscribe.mockReturnValue(() => undefined)
    mocks.create.mockImplementation(async (args: { onMaterialized: (id: string) => void }) => {
      mocks.getState.mockReturnValue(snapshot(true))
      args.onMaterialized(destinationHandle.remotePageId)
      return true
    })
    mocks.move.mockResolvedValue(true)
    mocks.call.mockResolvedValue({ ok: true, result: { closed: true } })
  })

  it('closes only the original remote page after the replacement is tracked', async () => {
    await expect(moveToServer()).resolves.toBe('moved')
    expect(mocks.call).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: 'browser.tabClose',
        params: { worktree: 'id:workspace', page: sourceHandle.remotePageId }
      })
    )
  })

  it('keeps the original when the replacement disappears while ordering its tab', async () => {
    mocks.move.mockImplementationOnce(async () => {
      mocks.getState.mockReturnValue(snapshot())
      return false
    })

    await expect(moveToServer()).resolves.toBe('kept-source')
    expect(mocks.call).not.toHaveBeenCalled()
  })

  it('keeps the original when it navigates during the move', async () => {
    mocks.move.mockImplementationOnce(async () => {
      const previous = snapshot(true)
      const changed = snapshot(true, { ...source, url: 'https://example.com/new-address' })
      mocks.getState.mockReturnValue(changed)
      mocks.subscribe.mock.calls[0]?.[0](changed, previous)
      return true
    })

    await expect(moveToServer()).resolves.toBe('kept-source')
    expect(mocks.call).not.toHaveBeenCalled()
  })
})
