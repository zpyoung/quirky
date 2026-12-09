import { describe, expect, it, vi } from 'vitest'
import { revealCreatedTerminal } from './terminal-create-reveal'
import type { RuntimeTerminalPresentation } from '../../../../shared/runtime-types'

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

function revealWithoutWindow(presentation: RuntimeTerminalPresentation | undefined) {
  return revealCreatedTerminal(revealArgs({ notifier: null, presentation }))
}

describe('revealCreatedTerminal without a window to reveal into', () => {
  it('warns only when the caller explicitly asked for focus', async () => {
    expect(await revealWithoutWindow(undefined)).toEqual({ surface: 'background' })
    expect(await revealWithoutWindow('background')).toEqual({ surface: 'background' })
    const focused = await revealWithoutWindow('focused')
    expect(focused.surface).toBe('background')
    expect(focused.warning).toBeDefined()
  })
})

describe('revealCreatedTerminal for a background create', () => {
  function revealBackground(overrides: Partial<RevealArgs> = {}) {
    const reveal = vi.fn(async () => ({ tabId: 'tab-1' }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only revealTerminalSession is read by a background reveal.
    const notifier = { revealTerminalSession: reveal } as unknown as RevealArgs['notifier']
    const result = revealCreatedTerminal(
      revealArgs({ notifier, presentation: 'background', ...overrides })
    )
    return { reveal, result }
  }

  it('gives a pane minted here an inactive tab, but leaves a caller-named or adopted pane alone', async () => {
    const minted = revealBackground()
    expect(await minted.result).toEqual({ surface: 'visible' })
    expect(minted.reveal).toHaveBeenCalledWith(
      'wt-1',
      expect.objectContaining({ activate: false, presentation: 'background' })
    )

    const named = revealBackground({ opts: { tabId: 'tab-1', leafId: 'leaf-1' } })
    expect(await named.result).toEqual({ surface: 'background', warning: undefined })
    expect(named.reveal).not.toHaveBeenCalled()

    const adopted = revealBackground({ adoptedStablePane: true })
    expect(await adopted.result).toEqual({ surface: 'background', warning: undefined })
    expect(adopted.reveal).not.toHaveBeenCalled()
  })
})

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
