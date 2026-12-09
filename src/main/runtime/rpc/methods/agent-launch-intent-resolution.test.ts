import { describe, expect, it, vi } from 'vitest'
import { AgentLaunch } from '../../../../shared/rpc-contract/agent-launch-params'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { resolveUnlaunchedIntent } from './agent-launch-intent-resolution'

function resolveWithDisabled(disabledTuiAgents: string[], params: Record<string, unknown>) {
  const showTerminalWorkspaceLaunchScope = vi.fn(async () => {
    throw new Error('workspace_resolved')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolution reads only these members before the stubbed workspace lookup throws.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({ disabledTuiAgents }) }),
    showTerminalWorkspaceLaunchScope
  } as unknown as QuirkyRuntimeService
  const resolved = resolveUnlaunchedIntent(
    AgentLaunch.parse({
      agent: 'opencode',
      target: { kind: 'existing', worktree: 'id:wt' },
      ...params
    }),
    runtime,
    null
  )
  return { resolved, showTerminalWorkspaceLaunchScope }
}

describe('resolveUnlaunchedIntent', () => {
  it.each(['chat', 'terminal'] as const)(
    'refuses a disabled agent on the %s surface before resolving its workspace',
    async (surface) => {
      const { resolved, showTerminalWorkspaceLaunchScope } = resolveWithDisabled(['opencode'], {
        surface
      })
      await expect(resolved).rejects.toMatchObject({
        code: 'agent_unconfigured',
        message: 'Agent opencode is disabled. Choose an enabled agent.'
      })
      expect(showTerminalWorkspaceLaunchScope).not.toHaveBeenCalled()
    }
  )

  it('resolves an enabled agent', async () => {
    const { resolved, showTerminalWorkspaceLaunchScope } = resolveWithDisabled(['codex'], {
      surface: 'chat'
    })
    await expect(resolved).rejects.toThrow('workspace_resolved')
    expect(showTerminalWorkspaceLaunchScope).toHaveBeenCalledOnce()
  })
})
