import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createWorktreeCopiedPaths: vi.fn(),
  createWorktreeLinkedPaths: vi.fn(),
  createWorktreeSharedPaths: vi.fn(),
  resolveWorktreeIncludePaths: vi.fn(async (): Promise<string[]> => []),
  resolveWorktreeSharedDirectories: vi.fn(async (): Promise<string[]> => [])
}))

vi.mock('../ipc/worktree-symlinks', () => ({
  createWorktreeCopiedPaths: mocks.createWorktreeCopiedPaths,
  createWorktreeLinkedPaths: mocks.createWorktreeLinkedPaths,
  createWorktreeSharedPaths: mocks.createWorktreeSharedPaths
}))
vi.mock('../git/worktree-include-file', () => ({
  resolveWorktreeIncludePaths: mocks.resolveWorktreeIncludePaths
}))
vi.mock('../git/worktree-shared-directories', () => ({
  resolveWorktreeSharedDirectories: mocks.resolveWorktreeSharedDirectories
}))

import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import { materializeRuntimeLocalWorktree } from './runtime-local-worktree-materialization'
import { createWorktreeCreateTimingRecorder } from '../worktree-create-timing'
import type { Worktree } from '../../shared/worktree/types'
import type { HostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'

function materialize(
  request: Partial<RuntimeManagedWorktreeCreateArgs>,
  store: object,
  onPersisted: (worktree: Worktree) => void = () => undefined
) {
  return materializeRuntimeLocalWorktree({
    request,
    repo: {
      id: 'repo-1',
      path: '/repo',
      displayName: 'Repo',
      badgeColor: '#000000',
      addedAt: 1,
      symlinkPaths: ['node_modules']
    },
    store,
    settings: { workspaceDir: '/worktrees', nestWorkspaces: true },
    created: {
      path: '/worktrees/app',
      head: 'abc123',
      branch: 'feature/app',
      isBare: false,
      isMainWorktree: false
    },
    remoteTrackingBase: null,
    sparseDirectories: [],
    checkoutExistingBranch: false,
    baseBranch: 'main',
    branchName: 'feature/app',
    effectiveRequestedName: 'app',
    effectiveSanitizedName: 'app',
    onMetadataPersisted: (worktree: Worktree) => {
      onPersisted(worktree)
      return null
    },
    timing: createWorktreeCreateTimingRecorder()
  } as never)
}

describe('materializeRuntimeLocalWorktree', () => {
  it('records tags with the metadata, then lineage, before filesystem setup', async () => {
    const order: string[] = []
    mocks.createWorktreeLinkedPaths.mockImplementationOnce(async () => {
      order.push('filesystem')
      throw new Error('link failed')
    })
    const store = {
      getProjectHostSetups: () => [],
      assignWorktreeTags: vi.fn(() => ['Urgent']),
      setWorktreeMeta: vi.fn((_target: HostWorktreeTarget, updates) => ({
        ...updates,
        hostId: 'local'
      }))
    }

    await expect(
      materialize({ tags: ['urgent'] }, store, (worktree) => {
        expect(worktree.tags).toEqual(['Urgent'])
        order.push('metadata')
      })
    ).rejects.toThrow('link failed')

    expect(order).toEqual(['metadata', 'filesystem'])
    expect(store.setWorktreeMeta).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ tags: ['Urgent'] })
    )
  })

  it('copies what others link to when nothing done there may reach them', async () => {
    mocks.resolveWorktreeSharedDirectories.mockResolvedValue(['packages/a/node_modules'])
    mocks.resolveWorktreeIncludePaths.mockResolvedValue(['.env'])
    mocks.createWorktreeCopiedPaths.mockResolvedValue([])
    mocks.createWorktreeLinkedPaths.mockReset()
    const store = {
      getProjectHostSetups: () => [],
      setWorktreeMeta: vi.fn((_target: HostWorktreeTarget, updates) => ({
        ...updates,
        hostId: 'local'
      }))
    }
    await materialize({ copiesLinkedPaths: true }, store)
    expect(mocks.createWorktreeLinkedPaths).not.toHaveBeenCalled()
    expect(mocks.createWorktreeSharedPaths).not.toHaveBeenCalled()
    expect(mocks.createWorktreeCopiedPaths).toHaveBeenLastCalledWith('/repo', '/worktrees/app', [
      'node_modules',
      'packages/a/node_modules',
      '.env'
    ])

    mocks.createWorktreeCopiedPaths.mockResolvedValue([{ path: 'node_modules', reason: 'entries' }])
    const { includeCopyWarning } = await materialize({ copiesLinkedPaths: true }, store)
    expect(includeCopyWarning).toContain('too large to copy into this workspace: node_modules')

    await materialize({}, store)
    expect(mocks.createWorktreeSharedPaths).toHaveBeenCalledWith('/repo', '/worktrees/app', [
      'packages/a/node_modules'
    ])
  })
})
