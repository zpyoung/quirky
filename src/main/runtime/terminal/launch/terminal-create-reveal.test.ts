import { describe, expect, it, vi } from 'vitest'
import { revealCreatedTerminal } from './terminal-create-reveal'
import type { RuntimeTerminalPresentation } from '../../../../shared/runtime-types'

type RevealArgs = Parameters<typeof revealCreatedTerminal>[0]

function revealArgs(
  overrides: Pick<RevealArgs, 'notifier' | 'presentation'> & Partial<RevealArgs>
): RevealArgs {
  return {
    workspace: { id: 'repo::/w', path: '/w' },
    ptyId: 'pty-1',
    handle: 'term_1',
    cwd: '/w',
    launchOpts: {},
    effectiveLaunchConfig: undefined,
    launchToken: undefined,
    opts: {},
    tabId: 'tab-1',
    leafId: 'leaf-1',
    adoptedStablePane: false,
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
      'repo::/w',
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
