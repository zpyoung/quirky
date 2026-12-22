import { describe, expect, it } from 'vitest'
import {
  agentLaunchCreateReceiptSchema,
  worktreeCreateReceiptSchema,
  worktreeHostedBaseSchema
} from './workspace-create-reply-schema'
import { reads, refuses } from './reply-schema-parse.test-fixture'

const UNTRIMMED = '  startup terminal failed  '

describe('the worktree create receipt', () => {
  it('reads every recorded create', () => {
    for (const result of [
      { worktree: { id: 'wt-1', displayName: 'ORC-1 Recorded issue' } },
      { worktree: { id: 'wt-2' }, warning: 'shallow clone' },
      { worktree: { id: 'repo-1::/w' }, warning: UNTRIMMED }
    ]) {
      expect(refuses(worktreeCreateReceiptSchema, result)).toBe(false)
    }
  })

  it('keeps the warning untrimmed, because both readers trim it themselves', () => {
    const reply = { worktree: { id: 'w' }, warning: UNTRIMMED }
    expect(reads(worktreeCreateReceiptSchema, reply)).toMatchObject({ warning: UNTRIMMED })
  })

  it('leaves the empty-id arm reachable rather than making it a decode failure', () => {
    const reply = { worktree: { id: '' } }
    expect(reads(worktreeCreateReceiptSchema, reply)).toMatchObject(reply)
  })

  it('names a receipt with no worktree record, which routed the phone to /session/undefined', () => {
    for (const result of [{ warning: 'x' }, { worktree: {} }, null]) {
      expect(refuses(worktreeCreateReceiptSchema, result)).toBe(true)
    }
  })
})

describe('the agent.launch receipt', () => {
  it('reads the recorded structured receipt whole', () => {
    const result = {
      outcome: { kind: 'structured', sessionId: 'sess-1', handle: 't-1' },
      worktreeId: 'repo-1::/w',
      warning: UNTRIMMED,
      receipt: {
        mode: 'structured',
        preferred: 'structured',
        reason: 'user_default',
        detail: 'Structured session created.'
      }
    }
    expect(reads(agentLaunchCreateReceiptSchema, result)).toMatchObject(result)
  })

  it('requires nothing under the container, because the reader guards every member', () => {
    expect(refuses(agentLaunchCreateReceiptSchema, {})).toBe(false)
  })

  it('names a receipt that is not an object at all', () => {
    for (const result of [null, 'launched', 7, true]) {
      expect(refuses(agentLaunchCreateReceiptSchema, result)).toBe(true)
    }
  })
})

describe('the hosted base resolvers', () => {
  it('reads both recorded successes', () => {
    const forked = { baseBranch: 'main', compareBaseRef: 'origin/main' }
    expect(refuses(worktreeHostedBaseSchema, { baseBranch: 'main' })).toBe(false)
    expect(refuses(worktreeHostedBaseSchema, forked)).toBe(false)
  })

  it('takes the error arm first, so a soft failure is never read as a base branch', () => {
    const reply = { error: 'pull request not found', baseBranch: 'main' }
    expect(reads(worktreeHostedBaseSchema, reply)).toMatchObject({
      error: 'pull request not found'
    })
  })

  it('keeps an empty soft-error message, which the create replaces with its own copy', () => {
    expect(reads(worktreeHostedBaseSchema, { error: '' })).toMatchObject({ error: '' })
  })

  it('forwards the rest of a start point the create spreads into its params', () => {
    const rest = {
      pushTarget: { kind: 'fork', remote: 'origin' },
      branchNameOverride: 'pr-12',
      maintainerCanModify: false
    }
    expect(reads(worktreeHostedBaseSchema, { baseBranch: 'main', ...rest })).toMatchObject(rest)
  })

  it('names a reply that is neither arm, where `in` was a TypeError', () => {
    for (const reply of [{}, 'main', null]) {
      expect(refuses(worktreeHostedBaseSchema, reply)).toBe(true)
    }
  })
})
