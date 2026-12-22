import { describe, expect, it } from 'vitest'
import {
  shouldDismissKeyboardAfterTerminalSend,
  type AgentSendKeyboardDismissalTab
} from './agent-send-keyboard-dismissal'

function terminalTab(overrides: Partial<AgentSendKeyboardDismissalTab> = {}) {
  return { type: 'terminal', title: 'Terminal', ...overrides }
}

const claude = { agentStatus: { agentType: 'claude' } }

type Case = [string, AgentSendKeyboardDismissalTab | null | undefined, boolean, boolean]

describe('shouldDismissKeyboardAfterTerminalSend', () => {
  it.each<Case>([
    ['dismisses for a live agent session', terminalTab(claude), true, true],
    [
      'dismisses off launchAgent before the first agent-status update lands',
      terminalTab({ launchAgent: 'codex' }),
      true,
      true
    ],
    ['keeps the keyboard when an agent send is rejected', terminalTab(claude), false, false],
    ['keeps the keyboard for a plain shell so commands stay typeable', terminalTab(), true, false],
    ['keeps the keyboard for a null agent status', terminalTab({ agentStatus: null }), true, false],
    // A truthy-empty agentType would otherwise dismiss on every shell Enter.
    [
      'treats an empty agent label as no agent',
      terminalTab({ agentStatus: { agentType: '' } }),
      true,
      false
    ],
    [
      'treats a blank agent label as no agent',
      terminalTab({ agentStatus: { agentType: '  ' } }),
      true,
      false
    ],
    [
      'treats a null label and launch agent as no agent',
      terminalTab({ agentStatus: { agentType: null }, launchAgent: null }),
      true,
      false
    ],
    [
      'falls through to launchAgent only when live status carries no agent',
      terminalTab({ agentStatus: { agentType: null }, launchAgent: 'claude' }),
      true,
      true
    ],
    [
      'never dismisses for a non-terminal tab',
      { type: 'markdown', title: 'README.md', ...claude },
      true,
      false
    ],
    ['never dismisses for a null tab', null, true, false],
    ['never dismisses for a missing tab', undefined, true, false],
    [
      'does not authorize dismissal from unknown status',
      terminalTab({ agentStatus: { agentType: 'unknown' } }),
      true,
      false
    ],
    [
      'does not authorize dismissal from a display-only title',
      terminalTab({ title: '✦ Gemini CLI' }),
      true,
      false
    ],
    [
      'still dismisses for a completed agent under a non-shell title',
      terminalTab({ agentStatus: { agentType: 'claude', state: 'done' } }),
      true,
      true
    ]
  ])('%s', (_name, tab, accepted, dismiss) => {
    expect(shouldDismissKeyboardAfterTerminalSend(tab, accepted)).toBe(dismiss)
  })

  it.each(['zsh', 'bash', 'pwsh'])(
    'keeps the keyboard when identity-only done status is stale under %s',
    (title) => {
      const tab = terminalTab({
        title,
        agentStatus: { agentType: 'claude', state: 'done' },
        launchAgent: 'claude'
      })
      expect(shouldDismissKeyboardAfterTerminalSend(tab, true)).toBe(false)
    }
  )
})
