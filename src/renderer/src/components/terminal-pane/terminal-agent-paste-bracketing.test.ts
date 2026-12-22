import { describe, expect, it, vi } from 'vitest'

import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import type { PaneForegroundAgentEntry } from '../../store/slices/pane-foreground-agent'
import { resolveProtectedMultilinePasteOptionsForPane } from './terminal-agent-paste-bracketing'
import { pasteTerminalText } from './terminal-bracketed-paste'
import { executeTerminalPastePlan } from './terminal-paste-executor'
import { planTerminalPasteWithYield } from './terminal-paste-coordinator'
import type { TerminalPasteTarget, TerminalPasteTextOptions } from './terminal-paste-model'
import { resolveTerminalPasteRuntime } from './terminal-paste-runtime'

const TAB_ID = 'tab-1'
const AGENT_LEAF = '11111111-1111-4111-8111-111111111111'
const SHELL_LEAF = '22222222-2222-4222-8222-222222222222'
const AGENT_PANE_KEY = `${TAB_ID}:${AGENT_LEAF}`

function agentEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'waiting',
    prompt: '',
    updatedAt: 0,
    stateStartedAt: 0,
    stateHistory: [],
    agentType: 'codex',
    paneKey: AGENT_PANE_KEY,
    ...overrides
  }
}

function foregroundEntry(
  overrides: Partial<PaneForegroundAgentEntry> = {}
): PaneForegroundAgentEntry {
  return { agent: null, shellForeground: false, ...overrides }
}

const CODEX_ON_AGENT_LEAF = { [AGENT_PANE_KEY]: agentEntry() }

function decide(
  args: Partial<Parameters<typeof resolveProtectedMultilinePasteOptionsForPane>[0]> = {}
): TerminalPasteTextOptions | undefined {
  return resolveProtectedMultilinePasteOptionsForPane({
    agentStatusByPaneKey: CODEX_ON_AGENT_LEAF,
    paneForegroundAgentByPaneKey: {},
    tabId: TAB_ID,
    leafId: AGENT_LEAF,
    ...args
  })
}

describe('resolveProtectedMultilinePasteOptionsForPane', () => {
  it('brackets an agent pane', () => {
    expect(decide()).toEqual({ forceBracketedPasteForMultiline: true })
  })

  it('leaves a plain shell pane alone so ESC[200~ never reaches a non-TUI program', () => {
    expect(decide({ leafId: SHELL_LEAF })).toBeUndefined()
  })

  it('gates per leaf, not per tab', () => {
    expect(decide({ tabId: 'other-tab' })).toBeUndefined()
  })

  it('ignores a pane whose agentType is not a TUI agent', () => {
    expect(
      decide({
        agentStatusByPaneKey: {
          [AGENT_PANE_KEY]: agentEntry({
            agentType: 'not-an-agent' as AgentStatusEntry['agentType']
          })
        }
      })
    ).toBeUndefined()
  })

  it('brackets on a process-confirmed agent even with no status row', () => {
    expect(
      decide({
        agentStatusByPaneKey: {},
        paneForegroundAgentByPaneKey: {
          [AGENT_PANE_KEY]: foregroundEntry({ agent: 'codex', shellForeground: false })
        }
      })
    ).toEqual({ forceBracketedPasteForMultiline: true })
  })

  it('vetoes a row rehydrated from disk across an app restart', () => {
    expect(
      decide({
        agentStatusByPaneKey: {
          [AGENT_PANE_KEY]: agentEntry({ restoredUnconfirmed: true })
        }
      })
    ).toBeUndefined()
  })

  it('still brackets a long-idle agent parked at done', () => {
    // Why: an idle-but-live agent sits at `done` with an old updatedAt. Gating on
    // state or the 30-minute freshness TTL would strip bracketing from exactly the
    // pane that needs it most.
    expect(
      decide({
        agentStatusByPaneKey: {
          [AGENT_PANE_KEY]: agentEntry({ state: 'done', updatedAt: 0, stateStartedAt: 0 })
        }
      })
    ).toEqual({ forceBracketedPasteForMultiline: true })
  })

  it('degrades to the pre-fix path instead of throwing on a malformed pane key', () => {
    // Why: makePaneKey throws on a non-UUID leaf or a tabId containing ':'. The throw
    // would escape before the paste helper's catch is attached, making the paste a
    // silent no-op with no error surface.
    expect(() => decide({ leafId: 'not-a-uuid' })).not.toThrow()
    expect(decide({ leafId: 'not-a-uuid' })).toBeUndefined()
    expect(() => decide({ tabId: 'tab:with:colons' })).not.toThrow()
    expect(decide({ tabId: 'tab:with:colons' })).toBeUndefined()
  })

  it('still brackets when shellForeground is latched true while an agent owns the pane', () => {
    // Why: shellForeground is republished only at OSC 133 boundaries, so a shell with
    // no 133 integration leaves it true while an agent runs. Measured live: vetoing on
    // it reinstated the submit bug.
    expect(
      decide({
        paneForegroundAgentByPaneKey: {
          [AGENT_PANE_KEY]: foregroundEntry({ shellForeground: true })
        }
      })
    ).toEqual({ forceBracketedPasteForMultiline: true })
  })
})

describe('leading-newline paste into a remote agent pane', () => {
  // Regression: a block starting with "\n" reached an agent whose DECSET 2004 was never seen, so
  // xterm rewrote the newline to CR and submitted the draft parked in its composer.
  const PASTED = '\nRemember: At the end of the day, we want the best possible code.'

  function remoteTarget(): TerminalPasteTarget {
    return {
      kind: 'terminal',
      paneId: 1,
      leafId: AGENT_LEAF,
      ptyId: 'remote:host-abc/pty-1',
      runtime: resolveTerminalPasteRuntime({
        platform: 'darwin',
        ptyId: 'remote:host-abc/pty-1'
      })
    }
  }

  it('frames the leading newline as pasted text instead of submit', async () => {
    const terminal = {
      modes: { bracketedPasteMode: false },
      options: { ignoreBracketedPasteMode: false },
      input: vi.fn(),
      paste: vi.fn()
    }
    const plan = await planTerminalPasteWithYield({
      text: PASTED,
      source: 'keyboard',
      target: remoteTarget(),
      terminalBracketedPasteMode: false,
      ...decide()
    })
    await executeTerminalPastePlan(plan, {
      pasteText: (text, options) => pasteTerminalText(terminal, text, options)
    })

    expect(plan.payload.lineCount).toBe(2)
    expect(plan.mode).toBe('bracketed-terminal')
    expect(terminal.input).toHaveBeenCalledWith(`\x1b[200~\r${PASTED.slice(1)}\x1b[201~`)
    expect(terminal.paste).not.toHaveBeenCalled()
  })

  it('a single-line paste stays on the direct path', async () => {
    const plan = await planTerminalPasteWithYield({
      text: 'no newline here',
      source: 'keyboard',
      target: remoteTarget(),
      terminalBracketedPasteMode: false,
      ...decide()
    })

    expect(plan.mode).toBe('direct')
  })
})
