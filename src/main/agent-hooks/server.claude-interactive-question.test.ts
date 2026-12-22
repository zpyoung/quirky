import { describe, expect, it } from 'vitest'
import { makePaneKey } from '../../shared/stable-pane-id'
import { AgentHookServer } from './server'
import { baselineOf, inferInterrupt, relayStatus, statusRow } from './hook-status-row-fixture'

const PANE_KEY = makePaneKey('tab-question', '11111111-1111-4111-8111-111111111111')

type ClaudeStatus = [
  state: 'working' | 'waiting',
  hookEventName: 'PermissionRequest' | 'PreToolUse',
  toolName: string,
  toolUseId: string,
  interactivePrompt?: string
]

function claudeServer(...statuses: ClaudeStatus[]): AgentHookServer {
  const server = new AgentHookServer()
  for (const [state, hookEventName, toolName, toolUseId, interactivePrompt] of statuses) {
    relayStatus(
      server,
      {
        state,
        agentType: 'claude',
        toolName,
        ...(interactivePrompt ? { interactivePrompt } : {})
      },
      {
        paneKey: PANE_KEY,
        tabId: 'tab-question',
        worktreeId: 'worktree-question',
        hookEventName,
        toolUseId
      },
      'connection-1'
    )
  }
  return server
}

// The renderer echoes the entry's prompt verbatim; these ingests carry none, and the server must
// strict-match that.
const answer = (server: AgentHookServer, overrides: { baselineUpdatedAt?: number } = {}) =>
  server.inferQuestionAnswered({ ...baselineOf(statusRow(server)), ...overrides })

const row = (state: 'working' | 'waiting', toolName: string) => [
  expect.objectContaining({ paneKey: PANE_KEY, state, agentType: 'claude', toolName })
]

function expectQuestionCleared(server: AgentHookServer): void {
  expect(server.getStatusSnapshot()).toHaveLength(1)
  const [entry] = server.getStatusSnapshot()
  expect(entry).toMatchObject({ paneKey: PANE_KEY, state: 'working', agentType: 'claude' })
  expect(entry.toolName).toBeUndefined()
  expect(entry.interactivePrompt).toBeUndefined()
}

describe('Claude interactive-question status transitions', () => {
  // Why: newer Claude reports the AskUserQuestion wait as PermissionRequest; the question must not
  // inherit real-permission stickiness from that shape.
  it.each([
    ['an AskUserQuestion wait', 'PreToolUse'],
    ['a PermissionRequest-shaped AskUserQuestion wait', 'PermissionRequest']
  ] as const)('clears %s when later tool work starts', (_shape, hookEventName) => {
    const server = claudeServer(
      ['waiting', hookEventName, 'AskUserQuestion', 'tool-question'],
      ['working', 'PreToolUse', 'Read', 'tool-after-answer']
    )

    expect(server.getStatusSnapshot()).toEqual(row('working', 'Read'))
  })

  it('keeps an actual permission request sticky during unrelated tool work', () => {
    const server = claudeServer(
      ['waiting', 'PermissionRequest', 'Bash', 'tool-needs-permission'],
      ['working', 'PreToolUse', 'Read', 'tool-unrelated']
    )

    expect(server.getStatusSnapshot()).toEqual(row('waiting', 'Bash'))
  })
})

describe('inferInterrupt for Claude interactive questions', () => {
  it.each(['PreToolUse', 'PermissionRequest'] as const)(
    'clears a %s AskUserQuestion wait after Escape',
    (hookEventName) => {
      const server = claudeServer([
        'waiting',
        hookEventName,
        'AskUserQuestion',
        'tool-question',
        '{"questions":[{"question":"Pick one"}]}'
      ])

      expect(inferInterrupt(server, 'plain-escape')).toBe(true)
      expectQuestionCleared(server)
      expect(statusRow(server).interrupted).toBeUndefined()
    }
  )

  it('rejects Escape when the question baseline is stale', () => {
    const server = claudeServer(['waiting', 'PreToolUse', 'AskUserQuestion', 'tool-question'])

    expect(inferInterrupt(server, 'plain-escape', { baselineUpdatedAt: 1 })).toBe(false)
    expect(server.getStatusSnapshot()).toEqual(row('waiting', 'AskUserQuestion'))
  })

  it.each([
    ['plain-escape', 'Bash'],
    ['ctrl-c', 'AskUserQuestion']
  ] as const)('does not clear a Claude wait from %s on %s', (intent, toolName) => {
    const server = claudeServer(['waiting', 'PermissionRequest', toolName, 'tool-wait'])

    expect(inferInterrupt(server, intent)).toBe(false)
    expect(server.getStatusSnapshot()).toEqual(row('waiting', toolName))
  })
})

describe('inferQuestionAnswered', () => {
  // Why: the answered question must also drop the tool identity so the question card cannot linger
  // on the working row.
  it.each([
    ['an AskUserQuestion wait when the submit keystroke is reported', 'PreToolUse'],
    ['a PermissionRequest-shaped AskUserQuestion wait (newer Claude)', 'PermissionRequest']
  ] as const)('clears %s', (_shape, hookEventName) => {
    const server = claudeServer(['waiting', hookEventName, 'AskUserQuestion', 'tool-question'])

    expect(answer(server)).toBe(true)
    expectQuestionCleared(server)
  })

  it('refuses when the cached status changed since the baseline was captured', () => {
    const server = claudeServer(['waiting', 'PreToolUse', 'AskUserQuestion', 'tool-question'])

    expect(answer(server, { baselineUpdatedAt: 1 })).toBe(false)
    expect(server.getStatusSnapshot()).toEqual(row('waiting', 'AskUserQuestion'))
  })

  it('never clears a real permission request', () => {
    const server = claudeServer(['waiting', 'PermissionRequest', 'Bash', 'tool-needs-permission'])

    expect(answer(server)).toBe(false)
    expect(server.getStatusSnapshot()).toEqual(row('waiting', 'Bash'))
  })

  it('ignores panes that are not waiting on a question', () => {
    const server = claudeServer(['working', 'PreToolUse', 'Read', 'tool-working'])

    expect(answer(server)).toBe(false)
    expect(server.getStatusSnapshot()).toEqual(row('working', 'Read'))
  })
})
