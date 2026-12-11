import { describe, expect, it, vi } from 'vitest'
import type {
  QuirkyUninstallPlan,
  QuirkyUninstallRunStepArgs
} from '../../../../../shared/uninstall/quirky-uninstall-types'
import { runQuirkyUninstallSteps } from './quirky-uninstall-plan-state'

const plan: QuirkyUninstallPlan = {
  installKind: 'mac-app',
  agents: [
    {
      agent: 'claude',
      paths: [{ path: '~/.claude/settings.json', quirkyData: null }],
      state: 'present',
      detail: null
    }
  ],
  cliCommand: null,
  backgroundService: { location: 'launchd', state: 'present', detail: null },
  hookScripts: { location: '~/.quirky/agent-hooks', state: 'present', detail: null },
  hosts: [],
  terminalDaemon: { location: '', state: 'present', detail: null },
  otherQuirkyBuildName: null,
  appPath: null
}

describe('runQuirkyUninstallSteps', () => {
  it('runs only the steps the plan has, and a thrown step marks just its own rows', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const runStep = vi.fn(async ({ step }: QuirkyUninstallRunStepArgs) => {
      if (step === 'background-service') {
        throw new Error('launchctl failed')
      }
      return {
        ...plan,
        agents: [{ ...plan.agents[0], state: 'removed' as const }],
        hookScripts: null,
        ...(step === 'terminal-daemon'
          ? {
              terminalDaemon: {
                location: '',
                state: 'needs-user' as const,
                detail: 'Close running terminals.'
              }
            }
          : {})
      }
    })

    const result = await runQuirkyUninstallSteps(plan, runStep, 'failed', () => {})

    expect(runStep.mock.calls.map(([args]) => args.step)).toEqual([
      'agent-hooks',
      'background-service',
      'hook-scripts',
      'terminal-daemon'
    ])
    expect(result.agents[0].state).toBe('removed')
    expect(result.backgroundService).toEqual({
      location: 'launchd',
      state: 'error',
      detail: 'failed'
    })
    expect(result.hookScripts?.state).toBe('removed')
    expect(result.terminalDaemon).toMatchObject({
      state: 'needs-user',
      detail: 'Close running terminals.'
    })
  })
})
