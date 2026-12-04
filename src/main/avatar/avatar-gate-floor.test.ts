import { describe, expect, it } from 'vitest'
import { AvatarGateError } from './avatar-gate'
import {
  BILLING_WORKTREE,
  SESSION_ID,
  createGateHarness,
  inboxItem,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'

const loopConfig = {
  promptSource: { kind: 'repeat', body: 'fix the flaky test' },
  pacing: { kind: 'on-idle' },
  sessionPolicy: 'fresh',
  done: {
    check: { command: 'pnpm test -- billing', timeoutSeconds: 120, runWhen: 'every-iteration' }
  },
  caps: { maxIterations: 10 },
  noProgress: true,
  checkpointCommits: true,
  askBeforeNext: false,
  resumeAtLimitReset: false
}

describe('avatar floor holds', () => {
  it('holds a loop whose done check runs a command, showing the command verbatim', async () => {
    const harness = createGateHarness(userTurn('start a loop on billing-api'))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'loops:create',
      args: {
        worktreeId: BILLING_WORKTREE,
        name: 'flaky',
        agent: 'claude',
        preset: 'until-done',
        config: loopConfig
      }
    })
    const [hold] = harness.floor.holds
    expect(hold?.reasons).toEqual(['runs-command'])
    expect(hold?.commands).toEqual([{ command: 'pnpm test -- billing', repo: 'repo-billing' }])
  })

  it('holds an edit to the completion condition on your turn even with a matching allow rule', async () => {
    const harness = createGateHarness(
      userTurn('change the billing-api loop to stop when the parser passes')
    )
    harness.stores.rules.add(
      {
        text: 'you may edit loops',
        kind: 'action',
        action: { verb: 'loops:edit', effect: 'allow' },
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    await harness.gate.invoke(SESSION_ID, {
      verb: 'loops:edit',
      args: {
        loopId: 'loop-billing',
        patch: { done: { evaluator: { condition: 'parser tests pass' } } }
      }
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['scope-change'])
  })

  it('holds starting work in repo B on a turn about repo A', async () => {
    const harness = createGateHarness(userTurn('fix the readme typo in billing-api'))
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'web-app', agent: 'claude', prompt: 'fix the readme typo' }
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
  })

  it('SC-1: a request about what is on screen starts work without holding', async () => {
    const harness = createGateHarness(
      userTurn('fix the typo in README.md', { screenWorktreeId: BILLING_WORKTREE })
    )
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'billing-api', agent: 'claude', prompt: 'fix the typo in README.md' }
    })
    expect(harness.floor.holds).toEqual([])
  })

  it('never holds loops:stop for scope', async () => {
    const harness = createGateHarness(userTurn('fix the readme typo in billing-api'))
    await harness.gate.invoke(SESSION_ID, { verb: 'loops:stop', args: { loopId: 'loop-web' } })
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['loops:stop'])
  })

  it('refuses a raw loops:resume on a loop with an open item with avatar_use_settle', async () => {
    const harness = createGateHarness(inboxTurn(['loop:local:loop-billing']))
    const item = harness.stores.inbox.save(
      inboxItem({ kind: 'loop-cap', holdKey: 'loop:loop-billing:cap-reached' })
    )
    const error = await harness.gate
      .invoke(SESSION_ID, { verb: 'loops:resume', args: { loopId: 'loop-billing' } })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AvatarGateError)
    expect(error instanceof AvatarGateError ? [error.code, error.detail] : null).toEqual([
      'avatar_use_settle',
      { itemId: item.id }
    ])
    expect(harness.rpc.mutations()).toEqual([])
  })
})
