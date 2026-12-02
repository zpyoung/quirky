/**
 * The exact sentences `orchestration.workerStart` puts in its mode receipt and in the refusal of a
 * chat worker it cannot start.
 *
 * The existing suites assert `toContain` fragments, and the CLI suite asserts a receipt handed to
 * it by a mock rather than one this code produced, so nothing held the wording. A dispatch receipt
 * is read next to dispatch records, so the whole sentence is the contract, not a fragment of it.
 *
 * Orchestration's module is a thin adapter over the shared `agent-launch/agent-launch-mode`, so
 * these sentences also pin the adapter's vocabulary: the shared default wording differs for the
 * remote-host and reused-terminal refusals, and only `WORKER_START_VOCABULARY` restores it.
 */

import { describe, expect, it } from 'vitest'
import {
  decideWorkerStartMode,
  refuseUnsupportedWorkerChat,
  type WorkerStartModeReceipt
} from './orchestration-worker-start-mode'

function chatReceipt(): WorkerStartModeReceipt {
  const receipt = decideWorkerStartMode({ params: { agent: 'claude', surface: 'chat' } })
  expect(receipt.mode).toBe('structured')
  return receipt
}

function refusal(why: string): string {
  return `Chat can't start here: ${why}.`
}

describe('worker-start mode receipt wording', () => {
  it('says a worker that asked for no chat started in a terminal', () => {
    expect(decideWorkerStartMode({ params: { agent: 'claude' } })).toEqual({
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'user_default',
      detail: 'Started Claude in a terminal.'
    })
  })

  it('says a chat worker was started as requested', () => {
    expect(chatReceipt()).toEqual({
      mode: 'structured',
      preferred: 'structured',
      reason: 'requested',
      detail: 'Started a structured chat session worker, as requested.'
    })
  })

  it.each([
    [
      'remote execution host',
      { agent: 'claude', on: 'server-1' },
      'this worker runs on a remote execution host'
    ],
    [
      'reused terminal',
      { agent: 'claude', terminal: 'term_1' },
      '--terminal reuses a running terminal agent'
    ],
    [
      'agent with no structured session',
      { agent: 'gemini' },
      'this agent has no structured session'
    ]
  ])('names the %s refusal in full', (_label, params, why) => {
    expect(() => decideWorkerStartMode({ params: { ...params, surface: 'chat' } })).toThrow(
      refusal(why)
    )
  })

  it.each([
    [
      'an unanswered host',
      null,
      'the execution host has not established structured session support'
    ],
    [
      'a host refusal with no reason',
      { supported: false },
      'the execution host cannot create one here'
    ],
    [
      'a WSL workspace',
      { supported: false, reason: 'wsl' as const },
      'this workspace runs under WSL'
    ],
    [
      'a remote workspace',
      { supported: false, reason: 'remote' as const },
      'this worker runs on a remote execution host'
    ]
  ])('names %s in full', (_label, support, why) => {
    expect(() => refuseUnsupportedWorkerChat(chatReceipt(), support)).toThrow(refusal(why))
  })

  it('leaves a settled terminal receipt untouched', () => {
    const terminal = decideWorkerStartMode({ params: { agent: 'claude' } })
    expect(refuseUnsupportedWorkerChat(terminal, null)).toEqual(terminal)
  })
})
