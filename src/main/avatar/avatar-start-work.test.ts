import { describe, expect, it } from 'vitest'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import {
  BILLING_WORKTREE,
  SESSION_ID,
  createGateHarness,
  userTurn
} from './avatar-gate.test-fixture'

describe('SC-1: a one-file request starts one agent', () => {
  it('creates one worktree with the agent, asks nothing, and logs the action', async () => {
    const harness = createGateHarness(
      userTurn('fix the typo in README.md', { screenWorktreeId: BILLING_WORKTREE })
    )
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.create', () => ({
      worktree: { id: 'repo-billing::/work/fix-readme-typo' }
    }))

    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.create',
      args: { repo: 'billing-api', agent: 'claude', prompt: 'fix the typo in README.md' }
    })

    expect(harness.rpc.mutations()).toEqual([
      {
        hostId: AVATAR_LOCAL_HOST_ID,
        method: 'worktree.create',
        params: expect.objectContaining({
          repo: 'billing-api',
          startupAgent: 'claude',
          startupPrompt: 'fix the typo in README.md'
        })
      }
    ])
    expect(harness.floor.holds).toEqual([])
    const [entry] = harness.stores.log.list()
    expect(entry?.kind).toBe('action')
    expect(entry?.body).toMatchObject({ verb: 'worktree.create', method: 'worktree.create' })
    expect(
      harness.stores.targets.findActive({
        kind: 'worktree',
        id: 'repo-billing::/work/fix-readme-typo',
        hostId: AVATAR_LOCAL_HOST_ID
      })
    ).not.toBeNull()
  })
})
