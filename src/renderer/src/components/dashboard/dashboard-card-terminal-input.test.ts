// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import type { AgentStatusEntry } from '../../../../shared/agent-status-types'
import {
  resolveDashboardCardTerminalInput,
  type DashboardCardTerminalInputState
} from './dashboard-card-terminal-input'

const MAC_ARGS = {
  ptyId: 'pty-1',
  worktreeId: 'wt-1',
  paneKey: 'tab-1:00000000-0000-4000-8000-000000000001',
  clientPlatform: 'darwin' as const
}

function stateWith(
  overrides: Partial<DashboardCardTerminalInputState> = {}
): Partial<DashboardCardTerminalInputState> {
  return {
    repos: [{ id: 'repo-1', connectionId: null, executionHostId: 'local' }],
    worktreesByRepo: { 'repo-1': [{ id: 'wt-1', repoId: 'repo-1' }] },
    ...overrides
  } as Partial<DashboardCardTerminalInputState>
}

function codexEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'waiting',
    prompt: '',
    updatedAt: 1,
    stateStartedAt: 1,
    stateHistory: [],
    agentType: 'codex',
    paneKey: MAC_ARGS.paneKey,
    ...overrides
  }
}

describe('resolveDashboardCardTerminalInput', () => {
  it('resolves a local macOS pane to client-host routing', () => {
    expect(resolveDashboardCardTerminalInput(stateWith(), MAC_ARGS)).toEqual({
      hostPlatform: 'darwin'
    })
  })

  it('follows the SSH host platform rather than the client OS', () => {
    const state = stateWith({
      repos: [{ id: 'repo-1', connectionId: 'conn-1', executionHostId: 'ssh:conn-1' }],
      sshConnectionStates: new Map([['conn-1', { remotePlatform: 'linux' }]])
    } as unknown as Partial<DashboardCardTerminalInputState>)
    expect(resolveDashboardCardTerminalInput(state, MAC_ARGS).hostPlatform).toBe('linux')
  })

  it('relays bracketed multiline paste for a confirmed Codex pane', () => {
    const profile = resolveDashboardCardTerminalInput(
      stateWith({
        agentStatusByPaneKey: { [MAC_ARGS.paneKey]: codexEntry() }
      }),
      MAC_ARGS
    )

    expect(profile.forceBracketedMultilineTextPaste).toBe(true)
  })

  it('does not relay stale restored agent paste authority', () => {
    const profile = resolveDashboardCardTerminalInput(
      stateWith({
        runtimeStatusByEnvironmentId: new Map([
          ['linux-box', { status: { hostPlatform: 'linux' } }]
        ]),
        agentStatusByPaneKey: {
          [MAC_ARGS.paneKey]: codexEntry({ restoredUnconfirmed: true })
        }
      } as unknown as Partial<DashboardCardTerminalInputState>),
      { ...MAC_ARGS, ptyId: 'remote:linux-box@@pty-1' }
    )

    expect(profile.forceBracketedMultilineTextPaste).toBeUndefined()
  })

  it("keeps the live SSH PTY's host after the worktree owner changes", () => {
    const state = stateWith({
      sshConnectionStates: new Map([['conn-live', { remotePlatform: 'linux' }]])
    } as unknown as Partial<DashboardCardTerminalInputState>)
    const profile = resolveDashboardCardTerminalInput(state, {
      ...MAC_ARGS,
      ptyId: 'ssh:conn-live@@pty-1'
    })
    expect(profile.hostPlatform).toBe('linux')
  })

  it("keeps the live runtime PTY's host after the worktree owner changes", () => {
    const state = stateWith({
      runtimeStatusByEnvironmentId: new Map([['env-live', { status: { hostPlatform: 'linux' } }]])
    } as unknown as Partial<DashboardCardTerminalInputState>)
    const profile = resolveDashboardCardTerminalInput(state, {
      ...MAC_ARGS,
      ptyId: 'remote:env-live@@pty-1'
    })
    expect(profile.hostPlatform).toBe('linux')
  })

  it('degrades to client-OS routing when the store has not hydrated', () => {
    expect(resolveDashboardCardTerminalInput({}, MAC_ARGS)).toEqual({ hostPlatform: 'darwin' })
  })

  it('does not enumerate unrelated store slices per card', () => {
    const state = stateWith() as Partial<DashboardCardTerminalInputState> & {
      unrelatedSlice?: unknown
    }
    Object.defineProperty(state, 'unrelatedSlice', {
      enumerable: true,
      get: () => {
        throw new Error('unrelated store slice was read')
      }
    })
    expect(() => resolveDashboardCardTerminalInput(state, MAC_ARGS)).not.toThrow()
  })
})
