import { describe, expect, it } from 'vitest'
import { TERMINAL_HOST_CAP_HINT } from '../../shared/terminal-spawn-error-copy'
import {
  BILLING_WORKTREE,
  SESSION_ID,
  createGateHarness,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import { AVATAR_TERMINAL_LIMIT_CODE } from './avatar-terminal-limit'

describe('a launch the Mac has no terminal left for', () => {
  // the reviewer the owner said yes to on the ShopScout card, refused at the host's shared cap
  const launch = {
    worktree: BILLING_WORKTREE,
    agent: 'codex',
    surface: 'terminal',
    prompt: 'Review PR #66 and merge it if you are happy.'
  }

  it.each([TERMINAL_HOST_CAP_HINT, `Failed to start terminal: ${TERMINAL_HOST_CAP_HINT}`])(
    'tells the avatar about the terminal limit and what frees room (%s)',
    async (refusalText) => {
      const harness = createGateHarness(userTurn('Yes, start the reviewer'))
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', () => {
        throw new AvatarRpcCallError('runtime_error', refusalText)
      })
      await expect(
        harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args: launch })
      ).rejects.toMatchObject({
        code: AVATAR_TERMINAL_LIMIT_CODE,
        message: expect.stringContaining('worktree.rmBatch')
      })
      const row = harness.stores.log
        .list({})
        .find((entry) => entry.kind === 'action' && entry.body.verb === 'agent.launch')
      // the row is the host's own failure; the advice is only for the avatar
      expect(row?.body).toMatchObject({ failed: 'runtime_error' })
      expect(JSON.stringify(row?.body)).not.toContain('worktree.rmBatch')
    }
  )

  it('keeps the code of a launch that failed for another reason', async () => {
    const harness = createGateHarness(userTurn('Yes, start the reviewer'))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', () => {
      throw new AvatarRpcCallError('runtime_error', 'worktree_not_found')
    })
    await expect(
      harness.gate.invoke(SESSION_ID, { verb: 'agent.launch', args: launch })
    ).rejects.toMatchObject({ code: 'runtime_error', message: 'worktree_not_found' })
  })
})
