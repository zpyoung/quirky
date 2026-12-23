import { describe, expect, it } from 'vitest'
import {
  selectFreshAgentRowForMobileTab,
  selectFreshExplicitAgentStatus
} from './runtime-hook-agent-row-selection'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../shared/agent-status-types'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-types'

const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const OTHER_PANE_KEY = 'tab-1:22222222-2222-4222-8222-222222222222'
const HANDLE = 'term_selection'
const PROVIDER_SESSION = { key: 'session_id' as const, id: 'session-1' }

function row(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  const now = Date.now()
  return {
    paneKey: PANE_KEY,
    tabId: 'tab-1',
    worktreeId: 'worktree',
    connectionId: null,
    terminalHandle: HANDLE,
    state: 'working',
    prompt: 'ship it',
    agentType: 'codex',
    receivedAt: now,
    stateStartedAt: now - 500,
    ...overrides
  }
}

describe('selectFreshExplicitAgentStatus', () => {
  it('matches on the terminal handle when the pane key has moved', () => {
    const selected = selectFreshExplicitAgentStatus({
      handle: HANDLE,
      paneKey: OTHER_PANE_KEY,
      hookRows: [row()]
    })
    expect(selected).toMatchObject({ status: 'working' })
  })

  it('ignores a row belonging to neither the handle nor the pane', () => {
    expect(
      selectFreshExplicitAgentStatus({
        handle: 'term_other',
        paneKey: OTHER_PANE_KEY,
        hookRows: [row()]
      })
    ).toBeNull()
  })

  it('refuses restored, identity-only and stale evidence rows', () => {
    const args = { handle: HANDLE, paneKey: PANE_KEY }
    expect(
      selectFreshExplicitAgentStatus({ ...args, hookRows: [row({ restoredUnconfirmed: true })] })
    ).toBeNull()
    expect(
      selectFreshExplicitAgentStatus({ ...args, hookRows: [row({ providerSessionOnly: true })] })
    ).toBeNull()
    expect(
      selectFreshExplicitAgentStatus({
        ...args,
        hookRows: [row({ receivedAt: Date.now() - AGENT_STATUS_STALE_AFTER_MS - 1 })]
      })
    ).toBeNull()
    expect(
      selectFreshExplicitAgentStatus({
        ...args,
        hookRows: [
          row({
            receivedAt: Date.now(),
            evidenceObservedAt: Date.now() - AGENT_STATUS_STALE_AFTER_MS - 1
          })
        ]
      })
    ).toBeNull()
  })

  it.each([
    { agentType: 'claude', toolName: 'AskUserQuestion' },
    { agentType: 'codex', toolName: 'request_user_input' },
    { agentType: 'codex', toolName: 'request_user_input_async', interactivePrompt: undefined },
    { agentType: 'codex', toolName: 'request_user_input_async', state: 'blocked' as const }
  ])('keeps blocking input for $agentType $toolName', (overrides) => {
    const selected = selectFreshExplicitAgentStatus({
      handle: HANDLE,
      paneKey: PANE_KEY,
      hookRows: [
        row({
          state: 'waiting',
          interactivePrompt: '{"questions":[{"title":"Which?"}]}',
          ...overrides
        })
      ]
    })
    expect(selected?.status).toBe('permission')
  })

  it.each([false, true])(
    'keeps approval ahead of an async question at the same instant, approval first: %s',
    (approvalFirst) => {
      const at = Date.now()
      const question = row({
        state: 'waiting',
        toolName: 'request_user_input_async',
        interactivePrompt: '{"questions":[{"title":"Which?"}]}',
        receivedAt: at
      })
      const approval = row({ paneKey: OTHER_PANE_KEY, state: 'blocked', receivedAt: at })
      const selected = selectFreshExplicitAgentStatus({
        handle: HANDLE,
        paneKey: PANE_KEY,
        hookRows: approvalFirst ? [approval, question] : [question, approval]
      })
      expect(selected?.status).toBe('permission')
    }
  )

  it('prefers a permission row over a working row stamped at the same instant', () => {
    const at = Date.now()
    const selected = selectFreshExplicitAgentStatus({
      handle: HANDLE,
      paneKey: PANE_KEY,
      hookRows: [
        row({ receivedAt: at }),
        row({ paneKey: OTHER_PANE_KEY, state: 'blocked', receivedAt: at })
      ]
    })
    expect(selected?.status).toBe('permission')
  })
})

describe('selectFreshAgentRowForMobileTab', () => {
  it('prefers the pane own row over one that only shares its terminal', () => {
    const selected = selectFreshAgentRowForMobileTab({
      paneKey: PANE_KEY,
      terminalHandle: HANDLE,
      hookRows: [
        row({ paneKey: OTHER_PANE_KEY, prompt: 'sibling pane', receivedAt: Date.now() }),
        row({ prompt: 'this pane', receivedAt: Date.now() - 50 })
      ]
    })
    expect(selected?.payload.prompt).toBe('this pane')
  })

  it('falls back to the terminal handle once the pane key no longer matches', () => {
    const selected = selectFreshAgentRowForMobileTab({
      paneKey: OTHER_PANE_KEY,
      terminalHandle: HANDLE,
      hookRows: [row()]
    })
    expect(selected).toMatchObject({ paneKey: PANE_KEY, payload: { prompt: 'ship it' } })
  })

  it('carries provider-session identity through a terminal-handle rejoin', () => {
    const selected = selectFreshAgentRowForMobileTab({
      paneKey: OTHER_PANE_KEY,
      terminalHandle: HANDLE,
      hookRows: [row({ providerSession: PROVIDER_SESSION })]
    })
    expect(selected?.providerSession).toEqual(PROVIDER_SESSION)
  })

  it('has no fallback when the tab is bound to no terminal', () => {
    expect(
      selectFreshAgentRowForMobileTab({
        paneKey: OTHER_PANE_KEY,
        terminalHandle: null,
        hookRows: [row()]
      })
    ).toBeNull()
  })

  it('refuses restored, resume-identity and stale rows', () => {
    const args = { paneKey: PANE_KEY, terminalHandle: HANDLE }
    expect(
      selectFreshAgentRowForMobileTab({ ...args, hookRows: [row({ restoredUnconfirmed: true })] })
    ).toBeNull()
    expect(
      selectFreshAgentRowForMobileTab({ ...args, hookRows: [row({ providerSessionOnly: true })] })
    ).toBeNull()
    expect(
      selectFreshAgentRowForMobileTab({
        ...args,
        hookRows: [row({ receivedAt: Date.now() - AGENT_STATUS_STALE_AFTER_MS - 1 })]
      })
    ).toBeNull()
    expect(
      selectFreshAgentRowForMobileTab({
        ...args,
        hookRows: [
          row({
            receivedAt: Date.now(),
            evidenceObservedAt: Date.now() - AGENT_STATUS_STALE_AFTER_MS - 1
          })
        ]
      })
    ).toBeNull()
  })
})
