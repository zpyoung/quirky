import { describe, expect, it } from 'vitest'
import { CHAT_SESSION, REQUEST_ID, chatWithToolRequest } from './avatar-gate.approval-fixture'
import {
  BILLING_WORKTREE,
  SESSION_ID,
  createGateHarness,
  userTurn
} from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'

const APPROVE = {
  verb: 'approval.respond',
  args: {
    request: { kind: 'chat', sessionId: CHAT_SESSION, requestId: REQUEST_ID },
    decision: 'approve'
  }
}

describe('the recheck after you approve a hold', () => {
  it('refuses an approval whose request changed while the card was open, and sends nothing', async () => {
    const harness = createGateHarness(userTurn('check the billing-api agent'))
    const world = chatWithToolRequest(harness, {
      detail: JSON.stringify({ command: 'git push --force' })
    })
    harness.floor.whileHeld = () => {
      world.request.body.detail = JSON.stringify({ command: 'rm -rf node_modules' })
    }

    await expect(harness.gate.invoke(SESSION_ID, APPROVE)).rejects.toMatchObject({
      code: 'avatar_state_changed',
      detail: { changed: ['approved request'] }
    })
    expect(harness.rpc.mutations()).toEqual([])
    expect(
      harness.stores.log.list({}).some((row) => row.kind === 'refused' && 'changed' in row.body)
    ).toBe(true)
  })

  it('refuses when the request was answered or the agent went away while held', async () => {
    const harness = createGateHarness(userTurn('check the billing-api agent'))
    const world = chatWithToolRequest(harness, {
      detail: JSON.stringify({ command: 'git push --force' })
    })
    harness.floor.whileHeld = () => {
      world.listed = false
    }
    await expect(harness.gate.invoke(SESSION_ID, APPROVE)).rejects.toMatchObject({
      code: 'avatar_state_changed'
    })
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('does not send an approved chat mutation to a different host fence', async () => {
    const harness = createGateHarness(userTurn('check the billing-api agent'))
    const world = chatWithToolRequest(harness, {
      detail: JSON.stringify({ command: 'git push --force' })
    })
    harness.floor.whileHeld = () => {
      world.fence += 1
    }
    await expect(harness.gate.invoke(SESSION_ID, APPROVE)).rejects.toMatchObject({
      code: 'avatar_state_changed',
      detail: { changed: ['chat host fence'] }
    })
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('refuses a removal whose merge state changed while held, even though you approved it', async () => {
    const harness = createGateHarness(userTurn('tidy up'))
    harness.destructive.add('worktree.rm')
    harness.stores.rules.add(
      {
        text: 'remove merged worktrees',
        kind: 'action',
        action: { verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'user'
    )
    let prState = 'merged'
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.ps', () => ({
      worktrees: [
        { worktreeId: BILLING_WORKTREE, path: '/work/billing', linkedPR: { state: prState } }
      ]
    }))
    // the turn doesn't name the worktree, so the call holds as out of scope
    harness.floor.whileHeld = () => {
      prState = 'open'
    }

    await expect(
      harness.gate.invoke(SESSION_ID, { verb: 'worktree.rm', args: { worktree: BILLING_WORKTREE } })
    ).rejects.toMatchObject({ code: 'avatar_state_changed' })
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('does not dispatch an approved action after the avatar session is replaced', async () => {
    const harness = createGateHarness(userTurn('check the billing-api agent'))
    chatWithToolRequest(harness, { detail: JSON.stringify({ command: 'git push --force' }) })
    harness.floor.whileHeld = () => {
      harness.session.sessionId = 'replacement-avatar'
    }
    try {
      await expect(harness.gate.invoke(SESSION_ID, APPROVE)).rejects.toMatchObject({
        code: 'caller_not_allowed'
      })
      expect(harness.rpc.mutations()).toEqual([])
    } finally {
      harness.close()
    }
  })

  it('runs the call once nothing changed while it was held', async () => {
    const harness = createGateHarness(userTurn('check the billing-api agent'))
    chatWithToolRequest(harness, { detail: JSON.stringify({ command: 'git push --force' }) })
    await harness.gate.invoke(SESSION_ID, APPROVE)
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual([
      'agentSession.respondToApproval'
    ])
  })
})

describe('a held message to a terminal', () => {
  it('types nothing when the agent left a bare shell before you approved (SC-16)', async () => {
    const harness = createGateHarness(userTurn('nudge the agent'))
    harness.agent.presence = { lastPersonInputAt: harness.agent.now - 3 * 60_000, focused: false }
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.send', () => {
      throw new AvatarRpcCallError('terminal_agent_not_sendable', 'No agent is running there.')
    })

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: 'term-1' }, text: 'Rerun the ranking eval' }
      })
    ).rejects.toMatchObject({ code: 'terminal_agent_not_sendable' })

    expect(harness.floor.holds[0]?.reasons).toEqual(['user-talking'])
    expect(harness.rpc.calls.find((call) => call.method === 'terminal.send')?.params).toMatchObject(
      {
        requireAgentStatus: 'sendable'
      }
    )
    expect(
      harness.stores.log
        .list({})
        .some((row) => row.kind === 'action' && row.body.verb === 'agent.message')
    ).toBe(false)
  })
})
