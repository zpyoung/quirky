import { describe, expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext } from '../core'

vi.mock('electron', () => ({
  app: { getPath: () => '/quirky-state', isPackaged: true }
}))

vi.mock('../../../skills/skill-discovery-target', () => ({
  resolveSkillDiscoveryTarget: vi.fn((target) => ({ kind: 'native-host', cwd: target?.cwd })),
  discoverSkillsOnTarget: vi.fn(async () => ({ skills: [], sources: [], scannedAt: 1 }))
}))
import { SKILL_METHODS } from './skills'
import {
  discoverSkillsOnTarget,
  resolveSkillDiscoveryTarget
} from '../../../skills/skill-discovery-target'

function makeContext(): RpcContext {
  return {
    runtime: {
      listRepos: () => [],
      resolveSkillDiscoveryProviderRoots: async () => ({})
    }
  } as unknown as RpcContext
}

function discoverMethod() {
  const method = eraseRpcMethods(SKILL_METHODS).find((entry) => entry.name === 'skills.discover')
  if (!method) {
    throw new Error('skills.discover method not registered')
  }
  return method
}

describe('skills.discover RPC', () => {
  it('only bypasses the host scan cache when the caller asks for a refresh', async () => {
    await discoverMethod().handler({ cwd: '/repo' }, makeContext())
    expect(vi.mocked(discoverSkillsOnTarget)).toHaveBeenLastCalledWith(expect.anything(), [], {
      providerRootOverrides: {},
      refresh: false
    })

    await discoverMethod().handler({ cwd: '/repo', refresh: true }, makeContext())
    expect(vi.mocked(discoverSkillsOnTarget)).toHaveBeenLastCalledWith(expect.anything(), [], {
      providerRootOverrides: {},
      refresh: true
    })
  })

  it('accepts a params payload from an older client that cannot send refresh', () => {
    expect(discoverMethod().params?.parse({ cwd: '/repo' })).toEqual({ cwd: '/repo' })
  })

  it('preserves portable filters through the server RPC boundary', async () => {
    await discoverMethod().handler(
      { names: ['orchestration'], sourceKinds: ['home'] },
      makeContext()
    )

    expect(vi.mocked(resolveSkillDiscoveryTarget)).toHaveBeenLastCalledWith(
      expect.objectContaining({ names: ['orchestration'], sourceKinds: ['home'] })
    )
  })

  it('accepts empty portable filters as an unbounded request', async () => {
    await discoverMethod().handler({ names: [], sourceKinds: [] }, makeContext())

    expect(vi.mocked(resolveSkillDiscoveryTarget)).toHaveBeenLastCalledWith(
      expect.objectContaining({ names: [], sourceKinds: [] })
    )
  })
})
