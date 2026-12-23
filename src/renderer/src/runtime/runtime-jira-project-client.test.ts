// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { jiraListProjectsForTarget, jiraStatusForTarget } from './runtime-jira-project-client'

const { callRuntimeRpc, rowLessSourceTarget } = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  rowLessSourceTarget: vi.fn(() => {
    throw new Error('Project inventory must not resolve the default host')
  })
}))
vi.mock('./runtime-rpc-client', () => ({ callRuntimeRpc }))
vi.mock('@/lib/default-creation-host', () => ({ rowLessSourceTarget }))

const project = { id: '10', key: 'ALP', name: 'Alpha', siteId: 'site' }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Jira project inventory target transport', () => {
  it.each([{ kind: 'local' as const }, { kind: 'environment' as const, environmentId: 'owner' }])(
    'sends status and project reads to the explicit $kind owner without a default-host lookup',
    async (target) => {
      callRuntimeRpc.mockImplementation(async (_target, method) =>
        method === 'jira.status' ? { connected: true, viewer: null } : [project]
      )
      await expect(jiraStatusForTarget(target)).resolves.toMatchObject({ connected: true })
      await expect(jiraListProjectsForTarget(target, 'all')).resolves.toEqual([project])
      expect(callRuntimeRpc).toHaveBeenNthCalledWith(1, target, 'jira.status', undefined, {
        timeoutMs: 15_000
      })
      expect(callRuntimeRpc).toHaveBeenNthCalledWith(
        2,
        target,
        'jira.listProjects',
        { siteId: 'all' },
        { timeoutMs: 30_000 }
      )
      expect(rowLessSourceTarget).not.toHaveBeenCalled()
    }
  )

  it('keeps the optional project selector absent and normalizes a malformed status', async () => {
    callRuntimeRpc.mockResolvedValue(undefined)
    await expect(jiraStatusForTarget({ kind: 'local' })).resolves.toEqual({
      connected: false,
      viewer: null
    })
    await jiraListProjectsForTarget({ kind: 'local' })
    expect(callRuntimeRpc).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'jira.listProjects',
      undefined,
      { timeoutMs: 30_000 }
    )
  })
})
