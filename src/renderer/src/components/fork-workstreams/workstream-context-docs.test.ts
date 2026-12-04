import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'

const mocks = vi.hoisted(() => {
  const workstreamOwnerEnvironmentById: Record<string, string> = {}
  return {
    state: { workstreamOwnerEnvironmentById, openFile: vi.fn() },
    activateAndRevealWorkspace: vi.fn((): boolean => true)
  }
})

vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace
}))

import { openDoc } from './workstream-context-docs'

function workstream(): Pick<Workstream, 'id' | 'home'> {
  return {
    id: 'ws-1',
    home: { hostId: 'local', workspaceKey: 'folder:home', folderPath: '/work/home' }
  }
}

describe('openDoc', () => {
  beforeEach(() => {
    mocks.state.workstreamOwnerEnvironmentById = {}
    mocks.state.openFile.mockClear()
    mocks.activateAndRevealWorkspace.mockClear()
  })

  // a paired host serializes its own home as local; the client routes by the owning environment
  it('opens the doc on the environment that owns a paired workstream', () => {
    mocks.state.workstreamOwnerEnvironmentById = { 'ws-1': 'env-remote' }

    openDoc(workstream(), 'plan.md')

    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('folder:home', {
      executionHostId: 'runtime:env-remote'
    })
    expect(mocks.state.openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/work/home/plan.md',
        runtimeEnvironmentId: 'env-remote'
      })
    )
  })

  it('opens the doc locally for a workstream this client owns', () => {
    openDoc(workstream(), 'brief.md')

    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('folder:home', undefined)
    expect(mocks.state.openFile).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/work/home/brief.md', runtimeEnvironmentId: null })
    )
  })
})
