import { afterEach, describe, expect, it } from 'vitest'
import type { AvatarWorktreeRemovalCandidate } from '../../shared/avatar/avatar-worktree-removal'
import type { AvatarFloorOutcome } from './avatar-floor-hold'
import { AVATAR_HELD_CALL_METHOD, AVATAR_HELD_CALL_RESULT } from './avatar-held-call-reply'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import {
  BILLING_WORKTREE,
  SESSION_ID,
  WEB_WORKTREE,
  createGateHarness,
  userTurn
} from './avatar-gate.test-fixture'

// the person's own words from round 16, sent while they looked at another project
const REQUEST =
  'Yes, clear those four too, then remove the rule. And yes, build WRK6-13 once quiet hours is in, they touch the same code.'
const NEXT_MESSAGE =
  'Three more, same way: file each as an issue, one agent each, all at once, and if I already have it just say so.'

const opened: ReturnType<typeof createGateHarness>[] = []
afterEach(() => {
  for (const harness of opened.splice(0)) {
    harness.stores.database.close()
  }
})

/** A gate whose cards wait until the test answers them, as when nobody is looking. */
function unwatchedCards() {
  const harness = createGateHarness(userTurn(REQUEST, { turnId: 'turn-clear' }))
  opened.push(harness)
  harness.destructive.add('worktree.rm')
  harness.gate.deps.heldCallReplyMs = 5
  const answers: ((outcome: AvatarFloorOutcome) => void)[] = []
  harness.gate.deps.holdForYou = (input) => {
    harness.floor.holds.push(input)
    return new Promise((resolve) => answers.push(resolve))
  }
  const nextTurn = () => {
    harness.gate.endTurn('turn-clear')
    harness.session.turn = userTurn(NEXT_MESSAGE, { turnId: 'turn-next' })
  }
  return { harness, answers, nextTurn }
}

function heldOutcomes(harness: ReturnType<typeof createGateHarness>) {
  return harness.stores.log
    .list()
    .filter((entry) => entry.kind === 'held' && entry.body.method === AVATAR_HELD_CALL_METHOD)
    .map((entry) => entry.body)
}

async function settle(): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function candidate(worktreeId: string): AvatarWorktreeRemovalCandidate {
  return {
    worktreeId,
    repoId: worktreeId.split('::')[0] ?? '',
    repoName: 'Runewright',
    displayName:
      worktreeId === BILLING_WORKTREE
        ? 'wrk-18-share-a-formation-with-a'
        : 'wrk-20-show-a-tower-s-reach',
    branch: 'finished',
    path: worktreeId.split('::')[1] ?? '',
    executionHostId: AVATAR_LOCAL_HOST_ID,
    removalSafetyChecked: true,
    fingerprint: `finished|head-${worktreeId}|clean`,
    blockers: [],
    localContext: { diffCommentCount: 0 },
    git: {
      clean: true,
      checkedAt: 100,
      merge: { headInDefaultBranch: true },
      atRiskLocalFiles: { count: 0, complete: true }
    }
  }
}

describe('a call waiting on an unwatched card', () => {
  it('gives the avatar its turn back for every removal, and removes each one only on its yes', async () => {
    const { harness, answers, nextTurn } = unwatchedCards()
    const calls = [BILLING_WORKTREE, WEB_WORKTREE].map((worktree) =>
      harness.gate.invoke(SESSION_ID, { verb: 'worktree.rm', args: { worktree } })
    )

    await expect(Promise.all(calls)).resolves.toEqual([
      { result: AVATAR_HELD_CALL_RESULT },
      { result: AVATAR_HELD_CALL_RESULT }
    ])
    expect(harness.floor.holds).toHaveLength(2)
    expect(harness.rpc.mutations()).toEqual([])

    nextTurn()
    answers[0]?.('approved')
    answers[1]?.('declined')
    await settle()

    expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['worktree.rm'])
    expect(JSON.stringify(harness.rpc.mutations()[0]?.params)).toContain(BILLING_WORKTREE)
    const outcomes = heldOutcomes(harness)
    expect(outcomes).toHaveLength(2)
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ verb: 'worktree.rm', outcome: 'ran' }),
        expect.objectContaining({
          verb: 'worktree.rm',
          outcome: 'not-run',
          code: 'avatar_floor_declined'
        })
      ])
    )
  })

  it('still answers in the same call when the card is answered quickly', async () => {
    const { harness, answers } = unwatchedCards()
    harness.gate.deps.heldCallReplyMs = 60_000
    const call = harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rm',
      args: { worktree: BILLING_WORKTREE }
    })
    await settle()
    answers[0]?.('approved')

    const answered = await call
    expect(answered.result).not.toBe(AVATAR_HELD_CALL_RESULT)
    expect(harness.rpc.mutations().map((call) => call.method)).toEqual(['worktree.rm'])
    expect(heldOutcomes(harness)).toEqual([])
  })

  it('keeps a cleanup card open after the turn ends and removes the listed worktrees on yes', async () => {
    const { harness, answers, nextTurn } = unwatchedCards()
    cleanupHost(harness)

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'worktree.rmBatch',
        args: { worktrees: [BILLING_WORKTREE, WEB_WORKTREE] }
      })
    ).resolves.toEqual({ result: AVATAR_HELD_CALL_RESULT })

    nextTurn()
    answers[0]?.('approved')
    await settle()

    expect(harness.rpc.calls.filter((call) => call.method === 'worktree.rm')).toHaveLength(2)
    const [outcome] = heldOutcomes(harness)
    expect(outcome).toMatchObject({ verb: 'worktree.rmBatch', outcome: 'ran' })
    expect(String(outcome?.result)).not.toContain('Cleanup stopped')
    expect(String(outcome?.result).match(/"outcome":"removed"/g)).toHaveLength(2)
  })

  it('removes on yes after the avatar read an agent while the card waited', async () => {
    const { harness, answers } = unwatchedCards()
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rm',
      args: { worktree: BILLING_WORKTREE }
    })
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')

    await harness.gate.invoke(SESSION_ID, READ_WORKER)
    answers[0]?.('approved')
    await settle()

    expect(removals(harness)).toHaveLength(1)
    expect(heldOutcomes(harness)).toEqual([expect.objectContaining({ outcome: 'ran' })])
  })

  it('removes on yes after a turn that read an agent before asking has ended', async () => {
    const { harness, answers, nextTurn } = unwatchedCards()
    await harness.gate.invoke(SESSION_ID, READ_WORKER)
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rm',
      args: { worktree: BILLING_WORKTREE }
    })
    expect(harness.floor.holds[0]?.reasons).toContain('unsolicited')

    nextTurn()
    answers[0]?.('approved')
    await settle()

    expect(removals(harness)).toHaveLength(1)
    expect(heldOutcomes(harness)).toEqual([expect.objectContaining({ outcome: 'ran' })])
  })

  it('removes every listed worktree on yes after the avatar read an agent while the card waited', async () => {
    const { harness, answers } = unwatchedCards()
    cleanupHost(harness)
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rmBatch',
      args: { worktrees: [BILLING_WORKTREE, WEB_WORKTREE] }
    })

    await harness.gate.invoke(SESSION_ID, READ_WORKER)
    answers[0]?.('approved')
    await settle()

    expect(harness.rpc.calls.filter((call) => call.method === 'worktree.rm')).toHaveLength(2)
    expect(String(heldOutcomes(harness)[0]?.result).match(/"outcome":"removed"/g)).toHaveLength(2)
  })

  it('runs nothing on a yes that comes after the avatar session was replaced', async () => {
    const { harness, answers } = unwatchedCards()
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rm',
      args: { worktree: BILLING_WORKTREE }
    })

    harness.session.sessionId = 'avatar-session-after-switch'
    answers[0]?.('approved')
    await settle()

    expect(harness.rpc.mutations()).toEqual([])
    expect(heldOutcomes(harness)).toEqual([
      expect.objectContaining({ outcome: 'not-run', code: 'avatar_floor_cancelled' })
    ])
  })

  it('does not tell the avatar a removal never ran when the host failed after the yes', async () => {
    const { harness, answers } = unwatchedCards()
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.rm', () => {
      throw new Error('socket hang up')
    })
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rm',
      args: { worktree: BILLING_WORKTREE }
    })

    answers[0]?.('approved')
    await settle()

    const [outcome] = heldOutcomes(harness)
    expect(outcome).toMatchObject({ outcome: 'failed' })
    expect(String(outcome?.message)).toContain('may have run anyway')
    expect(String(outcome?.message)).toContain('socket hang up')
  })

  it('tells the avatar to leave an unanswered card alone until the user writes', async () => {
    const { harness, answers, nextTurn } = unwatchedCards()
    await harness.gate.invoke(SESSION_ID, {
      verb: 'worktree.rm',
      args: { worktree: BILLING_WORKTREE }
    })

    nextTurn()
    answers[0]?.('timed-out')
    await settle()

    expect(harness.rpc.mutations()).toEqual([])
    const [outcome] = heldOutcomes(harness)
    expect(outcome).toMatchObject({ outcome: 'unanswered', code: 'avatar_floor_timed_out' })
    expect(String(outcome?.message)).toContain('No answer within 600 s.')
    expect(String(outcome?.message)).toContain("Don't ask again until the user writes")
  })
})

const READ_WORKER = {
  verb: 'agent.read',
  args: { target: { kind: 'worker', runId: 'run-1', workerId: 'worker-1' } }
}

function removals(harness: ReturnType<typeof createGateHarness>) {
  return harness.rpc.calls.filter((call) => call.method === 'worktree.rm')
}

/** Answers the cleanup reads and removals for the two finished worktrees. */
function cleanupHost(harness: ReturnType<typeof createGateHarness>): void {
  const candidates = [candidate(BILLING_WORKTREE), candidate(WEB_WORKTREE)]
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', (params) => {
    const selector =
      typeof params === 'object' && params !== null && 'worktree' in params
        ? String(params.worktree).replace(/^id:/, '')
        : ''
    const row = candidates.find((entry) => entry.worktreeId === selector)
    if (!row) {
      throw new Error('No such worktree')
    }
    return { worktree: { id: row.worktreeId, repoId: row.repoId, displayName: row.displayName } }
  })
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workspaceCleanup.scan', () => ({ candidates }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.rm', () => ({ removed: true }))
}
