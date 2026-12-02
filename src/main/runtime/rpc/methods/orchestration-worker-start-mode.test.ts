/**
 * A worker is a terminal agent unless its caller asks for a chat, and an asked-for chat that cannot
 * start is refused with the blocker named rather than started as a terminal.
 */

import { describe, expect, it } from 'vitest'
import {
  decideWorkerStartMode,
  refuseUnsupportedWorkerChat,
  type WorkerStartModeReceipt
} from './orchestration-worker-start-mode'

function decide(
  params: Parameters<typeof decideWorkerStartMode>[0]['params'] = {}
): WorkerStartModeReceipt {
  return decideWorkerStartMode({ params: { agent: 'claude', ...params } })
}

describe('worker start mode without a chat request', () => {
  it.each(['claude', 'codex', 'grok', 'cursor'] as const)(
    'starts a local %s worker in a terminal',
    (agent) => {
      expect(decide({ agent })).toMatchObject({
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'user_default',
        detail: expect.stringContaining('in a terminal.')
      })
    }
  )

  it.each([
    ['a remote --on', { on: 'server-1' }],
    ['an existing --terminal', { terminal: 'term_1' }],
    ['no agent at all', { agent: undefined }]
  ])('stays a terminal worker for %s without refusing', (_name, params) => {
    expect(decide(params).mode).toBe('terminal')
  })
})

describe('a chat worker', () => {
  it.each(['claude', 'codex'] as const)('starts a local %s worker structured', (agent) => {
    expect(decide({ agent, surface: 'chat' })).toMatchObject({
      mode: 'structured',
      preferred: 'structured',
      reason: 'requested'
    })
  })

  it.each([
    ['a new-child worktree', { worktree: 'new-child' }],
    ['a new-top-level worktree', { worktree: 'new-top-level' }],
    ['--model', { model: 'opus' }],
    ['--effort with its model', { model: 'opus', effort: 'high' }],
    ['both at once', { worktree: 'new-child', model: 'opus', effort: 'high' }]
  ])('is not refused for %s', (_name, params) => {
    expect(decide({ agent: 'claude', surface: 'chat', ...params }).mode).toBe('structured')
  })

  it.each([
    [
      'a remote --on',
      { on: 'server-1' },
      "Chat can't start here: this worker runs on a remote execution host."
    ],
    [
      'an existing --terminal',
      { terminal: 'term_1' },
      "Chat can't start here: --terminal reuses a running terminal agent."
    ],
    [
      'a non-structured agent',
      { agent: 'cursor' },
      "Chat can't start here: this agent has no structured session."
    ],
    [
      'no agent at all',
      { agent: undefined },
      "Chat can't start here: this agent has no structured session."
    ]
  ])('is refused for %s, naming the blocker', (_name, params, message) => {
    expect(() => decide({ agent: 'claude', surface: 'chat', ...params })).toThrow(message)
  })
})

describe('the executing host settles what the client cannot', () => {
  it.each([
    ['wsl', "Chat can't start here: this workspace runs under WSL."],
    ['remote', "Chat can't start here: this worker runs on a remote execution host."],
    ['agent', "Chat can't start here: the execution host cannot create one here."]
  ] as const)('refuses a chat on a %s refusal', (reason, message) => {
    const chat = decide({ surface: 'chat' })
    expect(() => refuseUnsupportedWorkerChat(chat, { supported: false, reason })).toThrow(message)
  })

  it('refuses on a refusal that names no reason', () => {
    expect(() =>
      refuseUnsupportedWorkerChat(decide({ surface: 'chat' }), { supported: false })
    ).toThrow("Chat can't start here: the execution host cannot create one here.")
  })

  it('leaves a supported chat and an already-terminal receipt alone', () => {
    expect(refuseUnsupportedWorkerChat(decide({ surface: 'chat' }), { supported: true }).mode).toBe(
      'structured'
    )
    const terminal = decide()
    expect(refuseUnsupportedWorkerChat(terminal, { supported: false, reason: 'wsl' })).toBe(
      terminal
    )
  })
})
