// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { jiraListPriorities } from './runtime-jira-client'
import { jiraListPrioritiesForTarget } from './runtime-jira-detail-client'
import { defaultScopeSource } from '@/lib/default-creation-host'

const transport = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('./runtime-rpc-client', () => ({ callRuntimeRpc: transport.rpc }))

beforeEach(() => {
  vi.clearAllMocks()
  transport.rpc.mockResolvedValue([])
})

describe('Jira priority owner transport', () => {
  it.each([{ kind: 'local' as const }, { kind: 'environment' as const, environmentId: 'owner' }])(
    'sends the captured $kind owner the selected site and returns its priorities',
    async (target) => {
      const priorities = [{ id: 'custom', name: 'Immediate' }]
      transport.rpc.mockResolvedValue(priorities)
      await expect(jiraListPrioritiesForTarget(target, 'site-1')).resolves.toBe(priorities)
      expect(transport.rpc).toHaveBeenCalledWith(
        target,
        'jira.listPriorities',
        { siteId: 'site-1' },
        { timeoutMs: 30_000 }
      )
    }
  )

  it('keeps absent site selection absent', async () => {
    await jiraListPrioritiesForTarget({ kind: 'local' }, null)
    expect(transport.rpc).toHaveBeenCalledWith(
      { kind: 'local' },
      'jira.listPriorities',
      undefined,
      {
        timeoutMs: 30_000
      }
    )
  })

  it('preserves the settings compatibility entry point', async () => {
    await jiraListPriorities(defaultScopeSource({ activeRuntimeEnvironmentId: 'legacy' }), null)
    expect(transport.rpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'legacy' },
      'jira.listPriorities',
      undefined,
      { timeoutMs: 30_000 }
    )
  })

  it('preserves the explicit-source compatibility entry point', async () => {
    await jiraListPriorities(
      { kind: 'task-source', provider: 'jira', projectId: 'project', hostId: 'runtime:source' },
      'site-1'
    )
    expect(transport.rpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'source' },
      'jira.listPriorities',
      { siteId: 'site-1' },
      { timeoutMs: 30_000 }
    )
  })

  it('propagates remote failure without retrying elsewhere', async () => {
    transport.rpc.mockRejectedValue(new Error('Owner unavailable'))
    await expect(
      jiraListPrioritiesForTarget({ kind: 'environment', environmentId: 'owner' }, 'site-1')
    ).rejects.toThrow('Owner unavailable')
    expect(transport.rpc).toHaveBeenCalledTimes(1)
  })
})
