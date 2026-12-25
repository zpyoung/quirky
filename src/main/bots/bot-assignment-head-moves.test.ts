import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FIRST,
  PR_URL,
  SECOND,
  mercuryAssignmentWorld,
  type AssignmentTree,
  type MercuryAssignmentWorld
} from '../mercury-tools/__fixtures__/mercury-assignment-world'
import { BotDeliveryStore } from './bot-delivery-store'

const THIRD = 'c3c3c3c3c3c3c3c3'

let world: MercuryAssignmentWorld
let tree: AssignmentTree

const fixView = () => world.assignments.view(world.assignments.require(tree.fix.assignmentId))
const push = (commitSha: string) => world.assignments.observePullRequestHead(PR_URL, commitSha)

function report(resultId: string, commitSha: string, prUrl = PR_URL) {
  world.clock.now += 60_000
  return world.assignments.submitResult(
    { kind: 'bot', botId: 'fixer' },
    {
      assignmentId: tree.fix.assignmentId,
      resultId,
      attempt: fixView().attempt,
      summary: 'Guarded the redirect',
      commitSha,
      prUrl
    }
  )
}

function reviewAt(commitSha: string) {
  return world.assignments.recordEvidence(
    { kind: 'bot', botId: 'reviewer' },
    {
      assignmentId: tree.fix.assignmentId,
      fromAssignmentId: tree.review.assignmentId,
      kind: 'review',
      verdict: 'pass',
      commitSha
    }
  )
}

beforeEach(async () => {
  world = mercuryAssignmentWorld({ now: Date.parse('2026-12-13T10:00:00Z') })
  tree = world.tree()
  await report('fix-1', FIRST)
})

afterEach(() => world.database.close())

describe('several pushes to one assignment’s PR', () => {
  it('follows a second push seen before any new result, and refuses a result at the first', async () => {
    expect(await push(SECOND)).toBe(1)
    await reviewAt(SECOND)

    expect(await push(THIRD)).toBe(1)
    expect(fixView().headSha).toBe(THIRD)
    expect(fixView().evidence.map(({ state }) => state)).toEqual(['stale'])
    expect(
      new BotDeliveryStore(world.database, () => world.clock.now)
        .list('reviewer')
        .map(({ occurrenceKey }) => occurrenceKey)
    ).toContain(`assignment:${tree.review.assignmentId}:head:${tree.fix.assignmentId}:${THIRD}`)

    await expect(report('fix-2', SECOND)).rejects.toMatchObject({ code: 'stale-commit' })
    expect(fixView()).toMatchObject({ headSha: THIRD, result: null })
    expect((await reviewAt(THIRD)).status).toBe('accepted')
    expect((await report('fix-3', THIRD)).status).toBe('accepted')
  })

  it('takes a result at an earlier commit once the PR itself returns to it', async () => {
    await push(SECOND)
    await push(THIRD)
    expect(await push(SECOND)).toBe(1)
    await expect(report('fix-2', THIRD)).rejects.toMatchObject({ code: 'stale-commit' })
    expect((await report('fix-2', SECOND)).status).toBe('accepted')
  })

  it('follows only the PR the attempt reported last', async () => {
    const replacement = 'https://github.com/acme/app/pull/8'
    await push(SECOND)
    await report('fix-2', THIRD, replacement)
    expect(await push('d4d4d4d4d4d4d4d4')).toBe(0)
    expect(fixView()).toMatchObject({ headSha: THIRD, result: { resultId: 'fix-2' } })
  })

  it('leaves a retried attempt alone until it reports a PR itself', async () => {
    await push(SECOND)
    await world.assignments.retry({ kind: 'owner' }, tree.fix.assignmentId)
    expect(await push(THIRD)).toBe(0)
    expect(fixView().headSha).toBe(SECOND)

    // the new attempt may settle on a commit the old one moved past
    expect((await report('fix-2', FIRST)).status).toBe('accepted')
    expect(await push(THIRD)).toBe(1)
  })
})
