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

function headWakes(botId: string): string[] {
  return new BotDeliveryStore(world.database, () => world.clock.now)
    .list(botId)
    .map(({ occurrenceKey }) => occurrenceKey)
    .filter((key) => key.includes(':head:'))
}

function checksAt(commitSha: string, verdict: 'pass' | 'fail') {
  return world.assignments.recordEvidence(
    { kind: 'bot', botId: 'shepherd' },
    {
      assignmentId: tree.fix.assignmentId,
      fromAssignmentId: tree.watch.assignmentId,
      kind: 'checks',
      verdict,
      commitSha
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

  it.each([
    { spelling: 'short and uppercase', respell: (sha: string) => sha.slice(0, 7).toUpperCase() },
    { spelling: 'full', respell: (sha: string) => sha.padEnd(40, sha.slice(0, 2)) }
  ])('treats a $spelling id of a past head as that head', async ({ respell }) => {
    await push(SECOND)
    await push(THIRD)
    await expect(report('fix-2', respell(SECOND))).rejects.toMatchObject({ code: 'stale-commit' })
    expect(fixView()).toMatchObject({ headSha: THIRD, result: null })

    expect(await push(respell(SECOND))).toBe(1)
    expect((await report('fix-2', SECOND)).status).toBe('accepted')
    expect(await push(SECOND)).toBe(0)
    expect(fixView().result?.resultId).toBe('fix-2')
  })

  it('wakes the judges and the parent each time the head returns to a commit', async () => {
    for (const commitSha of [SECOND, THIRD, SECOND, THIRD, SECOND]) {
      expect(await push(commitSha)).toBe(1)
      expect(await push(commitSha)).toBe(0)
    }
    expect(headWakes('reviewer')).toHaveLength(5)
    expect(headWakes('shepherd')).toHaveLength(5)
    expect(headWakes('lead')).toHaveLength(5)
  })

  it('wakes the judges when a retried attempt reaches a commit the old one had', async () => {
    await push(SECOND)
    await world.assignments.retry({ kind: 'owner' }, tree.fix.assignmentId)
    await report('fix-2', FIRST)
    expect(await push(SECOND)).toBe(1)
    expect(headWakes('reviewer')).toHaveLength(3)
  })

  it('refuses checks that finish after a second push, and takes a rerun at the new head', async () => {
    await push(SECOND)
    await push(THIRD)
    await expect(checksAt(SECOND, 'pass')).rejects.toMatchObject({ code: 'stale-commit' })
    expect(fixView().evidence).toEqual([])

    await checksAt(THIRD, 'fail')
    expect((await checksAt(THIRD.slice(0, 7), 'pass')).status).toBe('accepted')
    expect(
      fixView().evidence.map(({ verdict, state, commitSha }) => `${verdict}:${state}:${commitSha}`)
    ).toEqual([`fail:stale:${THIRD}`, `pass:valid:${THIRD}`])
  })

  it.each(['Acme/App#7', `${PR_URL}/files`])(
    'keeps following the PR when a later result writes its link as %s',
    async (prUrl) => {
      await push(SECOND)
      await report('fix-2', SECOND, prUrl)
      expect(await push(THIRD)).toBe(1)
      expect(await push('d4d4d4d4d4d4d4d4')).toBe(1)
    }
  )

  it('keeps following the PR when a later result links something else', async () => {
    await push(SECOND)
    await report('fix-2', SECOND, 'https://example.com/preview/7')
    expect(await push(THIRD)).toBe(1)
    expect(fixView()).toMatchObject({ headSha: THIRD, result: null })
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
