import { describe, expect, it, vi } from 'vitest'
import { revealCreatedTerminal } from './terminal-create-reveal'

type RevealArgs = Parameters<typeof revealCreatedTerminal>[0]

function revealArgs(overrides: Partial<RevealArgs> & Pick<RevealArgs, 'notifier'>): RevealArgs {
  return {
    workspace: { id: 'wt-1', path: '/repo' },
    ptyId: 'pty-1',
    handle: 'handle-1',
    cwd: '/repo',
    launchOpts: { launchAgent: 'claude' },
    effectiveLaunchConfig: { agentArgs: '--model haiku', agentEnv: {} },
    launchToken: 'token-1',
    adoptedStablePane: false,
    presentation: 'background',
    opts: {},
    tabId: 'tab-1',
    leafId: 'leaf-1',
    ...overrides
  }
}

describe('revealCreatedTerminal launch recipe', () => {
  it('hands a background launch its recipe so a resume replays the flags', () => {
    const rememberLaunchRecipe = vi.fn()
    revealCreatedTerminal(revealArgs({ notifier: { rememberLaunchRecipe } }))

    expect(rememberLaunchRecipe).toHaveBeenCalledWith({
      tabId: 'tab-1',
      leafId: 'leaf-1',
      launchConfig: { agentArgs: '--model haiku', agentEnv: {} },
      launchToken: 'token-1',
      launchAgent: 'claude'
    })
  })

  it('leaves an adopted pane alone', () => {
    const rememberLaunchRecipe = vi.fn()
    revealCreatedTerminal(
      revealArgs({ notifier: { rememberLaunchRecipe }, adoptedStablePane: true })
    )

    expect(rememberLaunchRecipe).not.toHaveBeenCalled()
  })

  it('leaves a visible reveal to carry the recipe itself', async () => {
    const rememberLaunchRecipe = vi.fn()
    const revealTerminalSession = vi.fn().mockResolvedValue(undefined)
    await revealCreatedTerminal(
      revealArgs({
        notifier: { rememberLaunchRecipe, revealTerminalSession },
        presentation: 'focused'
      })
    )

    expect(revealTerminalSession).toHaveBeenCalledOnce()
    expect(rememberLaunchRecipe).not.toHaveBeenCalled()
  })
})
