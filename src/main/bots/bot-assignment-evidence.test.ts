import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  BotAssignmentEvidenceKind,
  BotAssignmentVerdict,
  BotAssignmentView
} from '../../shared/bots/bot-assignment-types'
import { BotAssignments } from './bot-assignment-outcomes'
import { BotDatabase } from './bot-database'
import { BotDeliveryStore } from './bot-delivery-store'
import { BotStore } from './bot-store'

const LEAD = { kind: 'bot', botId: 'lead' } as const
const PR = 'https://github.com/acme/app/pull/7'
const FIRST = 'a1a1a1a1a1a1a1a1'
const SECOND = 'b2b2b2b2b2b2b2b2'
const FIRST_SHORT = FIRST.slice(0, 7).toUpperCase()
const FIRST_FULL = FIRST.padEnd(40, 'a1')

let root: string
let now: number
let database: BotDatabase
let deliveries: BotDeliveryStore
let assignments: BotAssignments

/** Evidence on the fix from the judge that carries its kind. */
async function record(
  kind: BotAssignmentEvidenceKind,
  verdict: BotAssignmentVerdict,
  { commitSha = FIRST, run = null }: { commitSha?: string; run?: string | null } = {}
): Promise<string> {
  now += 60_000
  const outcome = await assignments.recordEvidence(
    { kind: 'bot', botId: kind === 'review' ? 'reviewer' : 'shepherd' },
    {
      assignmentId: 'basg_fix',
      fromAssignmentId: kind === 'review' ? 'basg_review' : 'basg_watch',
      kind,
      verdict,
      commitSha,
      refs: run === null ? [] : [{ kind: 'check', ref: run }]
    }
  )
  return outcome.status
}

function view(assignmentId: string): BotAssignmentView {
  return assignments.view(assignments.require(assignmentId))
}

function completeFix() {
  return assignments.complete(LEAD, 'basg_fix', assignments.require('basg_fix').revision)
}

function evidenceWakes(): string[] {
  return deliveries
    .list('lead', ['ready'])
    .map(({ occurrenceKey }) => occurrenceKey)
    .filter((key) => key.startsWith('assignment:basg_fix:evidence:'))
}

/** Opens the store on disk, as a launch of Quirky does. */
function launch(): BotStore {
  database = new BotDatabase(root)
  const bots = new BotStore(database, () => now)
  deliveries = new BotDeliveryStore(database, () => now)
  assignments = new BotAssignments({ database, bots, deliveries, now: () => now })
  return bots
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bot-evidence-'))
  now = Date.parse('2026-12-12T10:00:00Z')
  const bots = launch()
  for (const id of ['lead', 'reviewer', 'shepherd']) {
    bots.saveBot({
      id,
      name: id,
      instructions: 'Fixture bot; no model runs.',
      channels: ['home'],
      schedule: null,
      template: null,
      model: null,
      paused: false,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null
    })
  }
  assignments.open({
    assignmentId: 'basg_lead',
    botId: 'lead',
    title: 'Triage the login loop',
    workstreamId: null,
    parentAssignmentId: null,
    acceptance: []
  })
  assignments.delegate(LEAD, 'basg_lead', {
    assignmentId: 'basg_fix',
    botId: 'lead',
    title: 'Fix the login loop',
    acceptance: [],
    kind: 'implement',
    executor: { kind: 'worker', agent: 'claude' }
  })
  await assignments.submitResult(LEAD, {
    assignmentId: 'basg_fix',
    resultId: 'fix-1',
    attempt: 1,
    summary: 'Guarded the redirect',
    commitSha: FIRST,
    prUrl: PR
  })
  for (const [assignmentId, kind, botId] of [
    ['basg_review', 'review', 'reviewer'],
    ['basg_watch', 'monitor', 'shepherd']
  ] as const) {
    assignments.delegate(LEAD, 'basg_lead', {
      assignmentId,
      botId,
      title: kind,
      acceptance: [],
      kind,
      executor: { kind: 'bot', botId },
      reviewOf: 'basg_fix'
    })
  }
})

afterEach(async () => {
  database.close()
  await rm(root, { recursive: true, force: true })
})

describe('a judge that judges the same commit again', () => {
  it('lets a rerun that turned green clear the failed checks', async () => {
    await record('checks', 'fail')
    await record('monitor', 'fail')
    expect(view('basg_fix').blockers).toContain('checks-failed')
    expect(view('basg_watch').blockers).toContain('checks-failed')

    expect(await record('checks', 'pass')).toBe('accepted')
    expect(await record('monitor', 'pass')).toBe('accepted')
    expect(view('basg_watch').blockers).not.toContain('checks-failed')
    // the replaced verdict was for this very commit, so nothing is out of date
    expect(view('basg_fix').blockers).toContain('awaiting-review')
    expect(view('basg_fix').blockers).not.toContain('evidence-stale')
    // the fix's carrier hears of all four verdicts, the replacements included
    expect(evidenceWakes()).toHaveLength(4)

    await record('review', 'pass')
    expect((await completeFix()).status).toBe('accepted')
  })

  it('blocks the fix again when a later run fails, and takes an identical repeat once', async () => {
    await record('review', 'pass')
    await record('checks', 'pass', { run: 'run/1' })
    expect(await record('checks', 'fail', { run: 'run/2' })).toBe('accepted')
    expect(await record('checks', 'fail', { run: 'run/2' })).toBe('duplicate')
    await expect(completeFix()).rejects.toMatchObject({ code: 'not-ready' })

    expect(await record('checks', 'pass', { run: 'run/3' })).toBe('accepted')
    expect(
      view('basg_fix')
        .evidence.filter(({ kind }) => kind === 'checks')
        .map(({ verdict, state }) => `${verdict}:${state}`)
    ).toEqual(['pass:stale', 'fail:stale', 'pass:valid'])
    expect((await completeFix()).status).toBe('accepted')
  })

  it('keeps refusing a review that changes its verdict at one commit', async () => {
    await record('review', 'fail')
    await expect(record('review', 'pass')).rejects.toMatchObject({ code: 'conflict' })
    expect(view('basg_fix').blockers).toContain('review-failed')
  })

  it('replaces, repeats and refuses alike when the rerun spells the commit another way', async () => {
    await record('checks', 'fail', { commitSha: FIRST_SHORT })
    expect(await record('checks', 'fail', { commitSha: FIRST_FULL })).toBe('duplicate')
    expect(await record('checks', 'pass', { commitSha: FIRST_FULL })).toBe('accepted')
    expect(
      view('basg_fix').evidence.map(
        ({ verdict, state, commitSha }) => `${verdict}:${state}:${commitSha}`
      )
    ).toEqual([`fail:stale:${FIRST}`, `pass:valid:${FIRST}`])

    await record('review', 'pass', { commitSha: FIRST_FULL })
    await expect(record('review', 'fail', { commitSha: FIRST_SHORT })).rejects.toMatchObject({
      code: 'conflict'
    })
    expect((await completeFix()).status).toBe('accepted')
  })

  it.each([
    { spelling: 'the same id', returned: FIRST },
    { spelling: 'its short id', returned: FIRST_SHORT },
    { spelling: 'its full id', returned: FIRST_FULL }
  ])(
    'counts a fresh verdict once the head returns to a commit judged before, by $spelling',
    async ({ returned }) => {
      await record('review', 'pass')
      await assignments.observePullRequestHead(PR, SECOND)
      await assignments.observePullRequestHead(PR, returned)
      await assignments.submitResult(LEAD, {
        assignmentId: 'basg_fix',
        resultId: 'fix-2',
        attempt: 1,
        summary: 'Put the first commit back',
        commitSha: returned,
        prUrl: PR
      })
      expect(view('basg_fix').blockers).toContain('awaiting-review')
      expect(view('basg_fix').blockers).not.toContain('evidence-stale')
      expect(await record('review', 'pass')).toBe('accepted')
      expect(view('basg_fix').blockers).not.toContain('awaiting-review')
      expect(view('basg_fix').evidence.map(({ state }) => state)).toEqual(['stale', 'valid'])
    }
  )
})

it('still follows the PR and refuses a past head after a restart between pushes', async () => {
  await assignments.observePullRequestHead(PR, SECOND)
  database.close()
  launch()

  await expect(
    assignments.submitResult(LEAD, {
      assignmentId: 'basg_fix',
      resultId: 'fix-late',
      attempt: 1,
      summary: 'Reported late',
      commitSha: FIRST_SHORT,
      prUrl: PR
    })
  ).rejects.toMatchObject({ code: 'stale-commit' })
  await expect(record('checks', 'pass')).rejects.toMatchObject({ code: 'stale-commit' })
  expect(await assignments.observePullRequestHead(PR, 'c3c3c3c3c3c3c3c3')).toBe(1)
  expect(view('basg_fix').headSha).toBe('c3c3c3c3c3c3c3c3')
})
