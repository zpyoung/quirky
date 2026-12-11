import { describe, expect, it } from 'vitest'
import type { CodexPaneAccountRecord } from '../../../codex/codex-pane-account-registry-types'
import { terminalAgentSessionId } from './terminal-agent-session-id'
import {
  preflightTerminalAccountRestart,
  type TerminalAccountRestartReceipt
} from './terminal-account-restart-preflight'

type LivePty = NonNullable<Parameters<typeof preflightTerminalAccountRestart>[0]['pty']>

const live: LivePty = {
  connected: true,
  paneKey: 'tab-1:leaf-1',
  launchAgent: 'codex',
  launchToken: 'launch-token',
  incarnationId: 'incarnation-1',
  launchIncarnationId: 'incarnation-1'
}
const recorded: CodexPaneAccountRecord = {
  selectionKey: 'host',
  accountId: 'account-a',
  homeRoute: 'account-home'
}
const sessionId = terminalAgentSessionId(live)
if (!sessionId) {
  throw new Error('fixture pane must carry a verified launch identity')
}
const receipt: TerminalAccountRestartReceipt = {
  sessionId,
  paneKey: 'tab-1:leaf-1',
  launchAgent: 'codex',
  selectionKey: 'host',
  accountId: 'account-a'
}

function preflight(
  overrides: {
    pty?: Partial<LivePty> | null
    recorded?: CodexPaneAccountRecord | null
    receipt?: Partial<TerminalAccountRestartReceipt>
  } = {}
) {
  return preflightTerminalAccountRestart({
    receipt: { ...receipt, ...overrides.receipt },
    pty: overrides.pty === null ? undefined : { ...live, ...overrides.pty },
    recordedCodexAccount: overrides.recorded === undefined ? recorded : overrides.recorded
  })
}

describe('terminal account restart preflight', () => {
  it('confirms a receipt that names the live launch and its recorded account', () => {
    expect(preflight()).toEqual({ ok: true, sessionId, accountId: 'account-a' })
  })

  it.each([
    ['a pane that is gone', { pty: null }, 'pane-not-live'],
    ['a disconnected pane', { pty: { connected: false } }, 'pane-not-live'],
    ['a pane with no verified launch', { pty: { launchToken: null } }, 'no-launch-identity'],
    [
      'a pane whose process was replaced after the launch',
      { pty: { incarnationId: 'incarnation-2' } },
      'no-launch-identity'
    ],
    [
      'a pane relaunched by the same agent',
      { pty: { launchToken: 'next-token' } },
      'launch-replaced'
    ],
    ['another pane', { receipt: { paneKey: 'tab-1:leaf-2' } }, 'pane-mismatch'],
    ['another agent', { receipt: { launchAgent: 'claude' as const } }, 'agent-mismatch'],
    ['no recorded account', { recorded: null }, 'no-account-proof'],
    [
      'a record written before route provenance',
      { recorded: { selectionKey: 'host', accountId: 'account-a' } },
      'no-account-proof'
    ],
    ['another account', { receipt: { accountId: 'account-b' } }, 'account-mismatch'],
    ['another selection lane', { receipt: { selectionKey: 'wsl:Ubuntu' } }, 'account-mismatch']
  ])('refuses %s', (_label, overrides, refusal) => {
    expect(preflight(overrides)).toEqual({ ok: false, refusal })
  })

  it('refuses a provider with no host-recorded launch account instead of using the selection', () => {
    const claude: LivePty = { ...live, launchAgent: 'claude' }
    const claudeSession = terminalAgentSessionId(claude)
    expect(
      preflightTerminalAccountRestart({
        receipt: { ...receipt, sessionId: claudeSession ?? '', launchAgent: 'claude' },
        pty: claude,
        recordedCodexAccount: recorded
      })
    ).toEqual({ ok: false, refusal: 'unsupported-provider' })
  })
})
