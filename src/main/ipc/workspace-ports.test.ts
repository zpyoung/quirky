import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: vi.fn(() => [])
  }
}))

import { registerWorkspacePortHandlers } from './workspace-ports'

function makeStore() {
  return {
    getRepos: vi.fn(() => [
      {
        id: 'local-repo',
        path: '/workspace/repo',
        displayName: 'Local Repo',
        badgeColor: '#000',
        addedAt: 0
      },
      {
        id: 'remote-repo',
        path: '/remote/repo',
        displayName: 'Remote Repo',
        badgeColor: '#000',
        addedAt: 0,
        connectionId: 'ssh-target'
      },
      {
        id: 'other-repo',
        path: '/workspace/other',
        displayName: 'Other Repo',
        badgeColor: '#000',
        addedAt: 0
      }
    ]),
    getAllWorktreeMeta: vi.fn(() => ({
      'local-repo::/workspace/repo': { displayName: 'Primary' },
      'remote-repo::/remote/repo': { displayName: 'Remote' },
      'other-repo::/workspace/other': { displayName: 'Other' },
      'malformed-worktree-id': { displayName: 'Malformed' }
    }))
  }
}

describe('registerWorkspacePortHandlers', () => {
  it('notifies renderers when a local worktree advertised URL changes', () => {
    const store = makeStore()
    type AdvertisedUrlListener = (event: { worktreeId: string; port: number }) => void
    let advertisedUrlListener: AdvertisedUrlListener | undefined
    const send = vi.fn()

    registerWorkspacePortHandlers(store as never, {
      advertisedUrlEvents: {
        onDidChange: (listener) => {
          advertisedUrlListener = listener
          return () => {}
        }
      },
      getWindows: () =>
        [
          {
            isDestroyed: () => false,
            webContents: {
              isDestroyed: () => false,
              send
            }
          }
        ] as never
    })

    expect(advertisedUrlListener).toBeTypeOf('function')
    const emitAdvertisedUrlChanged = advertisedUrlListener as AdvertisedUrlListener
    emitAdvertisedUrlChanged({ worktreeId: 'local-repo::/workspace/repo', port: 3002 })
    emitAdvertisedUrlChanged({ worktreeId: 'remote-repo::/remote/repo', port: 3003 })

    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('workspacePorts:advertised-url-changed', {
      worktreeId: 'local-repo::/workspace/repo',
      port: 3002
    })
  })

  it('unsubscribes the previous advertised URL listener when handlers are registered again', () => {
    const store = makeStore()
    const firstUnsubscribe = vi.fn()
    const secondUnsubscribe = vi.fn()
    const onDidChange = vi
      .fn()
      .mockReturnValueOnce(firstUnsubscribe)
      .mockReturnValueOnce(secondUnsubscribe)

    registerWorkspacePortHandlers(store as never, {
      advertisedUrlEvents: { onDidChange }
    })
    registerWorkspacePortHandlers(store as never, {
      advertisedUrlEvents: { onDidChange }
    })

    expect(firstUnsubscribe).toHaveBeenCalledTimes(1)
    expect(secondUnsubscribe).not.toHaveBeenCalled()
  })
})
