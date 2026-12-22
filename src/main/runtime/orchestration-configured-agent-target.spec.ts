import { describe, expect, it, vi } from 'vitest'
import { QuirkyRuntimeService } from './quirky-runtime'
import { resolveConfiguredWorkerAgent } from './orchestration/configured-worker-agent-selector'

export function registerOrchestrationConfiguredAgentTargetTests(): void {
  it.each(['folder', 'ssh'] as const)(
    'resolves the %s target before interpreting an alias',
    async (kind) => {
      const scope = {
        path: '/opt/repo',
        connectionId: kind === 'ssh' ? 'ssh-1' : null
      }
      const context = {
        resolveTerminalWorkspaceLaunchScope: vi.fn(async () => scope),
        resolveOrchestrationAgentLauncher: vi.fn((selector: string) =>
          resolveConfiguredWorkerAgent(selector, { opencode: '/opt/My\\ Agent/opencode-private' })
        )
      }
      const result =
        await QuirkyRuntimeService.prototype.resolveOrchestrationAgentLauncherForTarget.call(
          context,
          'opencode-private',
          { worktree: 'id:workspace' }
        )
      expect(result).toBe('opencode')
      expect(context.resolveTerminalWorkspaceLaunchScope).toHaveBeenCalledWith('id:workspace')
      expect(context.resolveOrchestrationAgentLauncher).toHaveBeenCalledWith('opencode-private')
    }
  )

  describe('canonical worker agent target', () => {
    it('keeps canonical selectors authoritative without probing another host', async () => {
      const resolve = vi.fn()
      expect(
        await QuirkyRuntimeService.prototype.resolveOrchestrationAgentLauncherForTarget.call(
          { resolveTerminalWorkspaceLaunchScope: resolve },
          'opencode',
          { worktree: 'id:remote' }
        )
      ).toBe('opencode')
      expect(resolve).not.toHaveBeenCalled()
    })
  })
}
