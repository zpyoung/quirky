import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { afterEach, expect, it } from 'vitest'
import { behaviorPlan } from '../contracts/behavior-comparison-fixture'
import { smallCase } from '../contracts/dataset-fixture'
import {
  comparisonPlan,
  openComparisonFixture,
  recorded,
  recording
} from '../contracts/reviewer-comparison-fixture'
import { newWorkspaceId } from '../dataset/evaluation-workspaces'
import { STALE_COMPLETION } from '../seeds/stale-completion'
import { developmentScore } from './development-score'
import { armSubject, type Recording, type ReviewPlan } from './review-plan'
import type { Reviewer, ReviewRequest } from './reviewer'
import { REPORT_FILE } from './reviewer-brief'
import { sessionRefusals, sessionReviewer } from './session-reviewer'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open(...input: Parameters<typeof openComparisonFixture>) {
  const fixture = await openComparisonFixture(...input)
  cleanups.push(() => fixture.db.close())
  return fixture
}

const DEFECT = smallCase('sum', 'defect', 3)
const REPORT = JSON.stringify({ version: 1, findings: [] })
const live = (maxSpend = '1000000'): Partial<ReviewPlan> => ({
  budget: { maxReviews: 4, minutesPerReview: 10, maxSpend: { currency: 'USD', micros: maxSpend } },
  repeats: 2,
  runner: { kind: 'sessions' }
})

/** A reviewer that answers at once, unless a test says otherwise. */
function answering(changes: Partial<Reviewer> = {}) {
  const requests: ReviewRequest[] = []
  const stopped: string[] = []
  const reviewer: Reviewer = {
    start: async (request) => {
      requests.push(request)
      writeFileSync(join(request.directory, REPORT_FILE), REPORT)
      return { sessionId: `session-${requests.length}`, problem: null, startedAt: null }
    },
    poll: async () => ({ state: 'ended', durationMs: 1000 }),
    stop: async (sessionId) => {
      stopped.push(sessionId)
      return { spend: { currency: 'USD', micros: '100000' }, tokens: null }
    },
    ...changes
  }
  return { reviewer, requests, stopped }
}

it('gives every reviewer the work alone, in a folder of its own', async () => {
  const { reviewer, requests } = answering()
  const seen: string[][] = []
  const watched: Reviewer = {
    ...reviewer,
    start: (request) => {
      seen.push(readdirSync(request.directory))
      return reviewer.start(request)
    }
  }
  const [defect, control] = STALE_COMPLETION
  if (!defect || !control) {
    throw new Error('Expected the pair')
  }
  const fixture = await open(
    [
      [defect, 'development'],
      [control, 'development']
    ],
    { reviewer: watched }
  )
  const reviewId = fixture.approve(comparisonPlan())
  expect(await fixture.runs.advance(reviewId, () => true)).toBe('ended')

  expect(requests).toHaveLength(4)
  expect(new Set(requests.map(({ directory }) => directory)).size).toBe(4)
  expect(requests.filter(({ directory }) => existsSync(directory))).toEqual([])
  expect(seen.every((names) => names.join() === 'repository')).toBe(true)
  const told = requests.map(({ brief }) => brief).join('\n')
  expect(told).toContain(defect.participant.requirements)
  for (const { facts, answers } of [defect, control]) {
    for (const secret of [
      facts.family,
      facts.title,
      facts.label,
      answers.expected,
      ...answers.checks,
      ...answers.tests.map(({ path }) => path),
      ...answers.defects.flatMap(({ id, expected, observed }) => [id, expected, observed])
    ]) {
      expect(told).not.toContain(secret)
    }
  }
  // Only a started agent gets the change as a file, so recorded reviews keep their inputs.
  expect(
    fixture.store.reviews(reviewId).map(({ input }) => Object.keys(input ?? {}).join())
  ).toEqual(Array.from({ length: 4 }, () => 'digest,commit'))
  // Each round goes to both reviewers in turn, so stopping early leaves pairs.
  expect(new Set(requests.slice(0, 2).map(({ arm }) => arm.id)).size).toBe(2)
  expect(new Set(requests.slice(0, 2).map(({ inputDigest }) => inputDigest)).size).toBe(1)
})

it('stops at the spending limit, and when a charge is unknown', async () => {
  const afford = answering()
  const fixture = await open([[DEFECT, 'development']], { reviewer: afford.reviewer })
  const reviewId = fixture.approve(comparisonPlan(live('300000')))
  await fixture.runs.advance(reviewId, () => true)
  expect(fixture.store.get(reviewId)).toMatchObject({
    state: 'stopped',
    stopReason: 'budget_spend'
  })
  expect(afford.requests).toHaveLength(3)

  const silent = answering({ stop: async () => ({ spend: null, tokens: null }) })
  const other = await open([[DEFECT, 'development']], { reviewer: silent.reviewer })
  const unknown = other.approve(comparisonPlan(live()))
  await other.runs.advance(unknown, () => true)
  expect(other.store.get(unknown)).toMatchObject({ stopReason: 'budget_spend_unknown' })
  expect(silent.requests).toHaveLength(1)
  expect(
    other
      .results(unknown)
      .arms.map(({ all }) => all.notRun)
      .sort()
  ).toEqual([1, 2])
})

it('tells a search how many of the candidate’s times are unknown, because its total leaves them out', async () => {
  const untimed = answering({ poll: async () => ({ state: 'ended', durationMs: null }) })
  const fixture = await open([[DEFECT, 'development']], { reviewer: untimed.reviewer })
  const plan = comparisonPlan()
  const reviewId = fixture.approve(plan)
  await fixture.runs.advance(reviewId, () => true)
  const [arm] = plan.arms
  const candidate = arm ? armSubject(arm) : ''
  expect(developmentScore(fixture.experiments, fixture.store, reviewId, candidate)).toMatchObject({
    state: 'settled',
    metrics: { all: { time: { totalMs: 0 } } },
    evidence: { unknownTimes: 1 }
  })
})

it('ends a review whose time is up, and never reads it as a clean pass', async () => {
  let clock = 1_000_000
  const slow = answering({ poll: async () => ({ state: 'running' }) })
  const fixture = await open([[DEFECT, 'development']], {
    reviewer: slow.reviewer,
    now: () => clock
  })
  const reviewId = fixture.approve(comparisonPlan())
  expect(await fixture.runs.advance(reviewId, () => true)).toBe('waiting')
  expect(slow.stopped).toEqual([])
  clock += 10 * 60_000
  expect(await fixture.runs.advance(reviewId, () => true)).toBe('waiting')
  expect(slow.stopped).toEqual(['session-1'])
  expect(fixture.store.reviews(reviewId)[0]).toMatchObject({
    state: 'incomplete',
    reason: 'timed_out',
    report: null,
    durationMs: 10 * 60_000
  })
})

it('keeps what a reviewer says the change does and its tokens, and refuses a report with a bad claim', async () => {
  const claim = { path: 'answer.js', line: 1, basis: 'observed', statement: 'sum() is new.' }
  const elsewhere = { ...claim, line: 40, basis: 'conditional' }
  const answered = (id: string, claims: object[]): Recording => ({
    ...recording(DEFECT, id, []),
    report: { version: 1, findings: [], claims: JSON.parse(JSON.stringify(claims)) }
  })
  const fixture = await open([[DEFECT, 'development']])
  const reviewId = fixture.approve(
    behaviorPlan([DEFECT], {
      runner: recorded([
        { ...answered('a', [claim, elsewhere]), tokens: { input: 900, output: 50 } },
        answered('b', [claim, { ...claim, basis: 'certain' }])
      ])
    })
  )
  await fixture.runs.advance(reviewId, () => true)
  const reviews = fixture.store.reviews(reviewId)
  expect(reviews.find(({ armId }) => armId === 'a')).toMatchObject({
    state: 'completed',
    report: {
      findings: [],
      claims: [
        { ...claim, located: true },
        { ...elsewhere, located: false }
      ]
    },
    tokens: { input: 900, output: 50 }
  })
  expect(reviews.find(({ armId }) => armId === 'b')).toMatchObject({
    state: 'incomplete',
    reason: 'unusable_report',
    tokens: null
  })
})

it('clears up after a crash, so that hidden tests can run again', async () => {
  const fixture = await open([[DEFECT, 'development']])
  const reviewId = fixture.approve(
    comparisonPlan({ runner: recorded([recording(DEFECT, 'a', []), recording(DEFECT, 'b', [])]) })
  )
  const [first] = fixture.store.reviews(reviewId)
  const workspaceId = newWorkspaceId()
  fixture.store.opening(reviewId, 0, workspaceId)
  const { path } = await fixture.experiments.openWorkspace(
    fixture.store.get(reviewId).experimentId ?? '',
    first?.taskId ?? '',
    workspaceId
  )
  await expect(fixture.workspaces.withEvaluatorDirectory(async () => 'ran')).rejects.toThrow(
    'participant_at_work'
  )

  await fixture.workspaces.removeAbandoned()
  expect(existsSync(path)).toBe(false)
  expect(await fixture.workspaces.withEvaluatorDirectory(async () => 'ran')).toBe('ran')
  await fixture.runs.advance(reviewId, () => true)
  expect(fixture.results(reviewId).arms.map(({ all }) => all.completed)).toEqual([1, 1])
})

it('replays a recorded review after a restart, however long the app was closed', async () => {
  let clock = Date.now() - 60 * 60_000
  const recordings = [recording(DEFECT, 'a', []), recording(DEFECT, 'b', [])]
  const fixture = await open([[DEFECT, 'development']], { now: () => clock })
  const reviewId = fixture.approve(
    comparisonPlan({
      runner: recorded(recordings),
      budget: { maxReviews: 2, minutesPerReview: 10, maxSpend: null }
    })
  )
  await fixture.runs.advance(reviewId, () => false)
  expect(fixture.store.reviews(reviewId)[0]).toMatchObject({ state: 'running' })

  clock = Date.now()
  await fixture.workspaces.removeAbandoned()
  await fixture.runs.advance(reviewId, () => true)
  expect(fixture.results(reviewId).arms.map(({ all }) => all.completed)).toEqual([1, 1])
})

it('asks for the same session again when a crash lost the answer, and keeps its workspace', async () => {
  const { reviewer, requests } = answering()
  let crashes = 1
  const fixture = await open([[DEFECT, 'development']], {
    reviewer: {
      ...reviewer,
      start: async (request) => {
        const started = await reviewer.start(request)
        if (crashes > 0) {
          crashes -= 1
          throw new Error('The app quit')
        }
        return started
      }
    }
  })
  const reviewId = fixture.approve(comparisonPlan())
  await expect(fixture.runs.advance(reviewId, () => true)).rejects.toThrow('The app quit')
  await fixture.workspaces.removeAbandoned()
  await fixture.runs.advance(reviewId, () => true)
  expect(requests).toHaveLength(3)
  expect(requests[1]).toEqual(requests[0])
  expect(fixture.store.get(reviewId).state).toBe('finished')
})

it('starts nothing before the owner approves the exact plan, with a budget for all of it', async () => {
  const { reviewer, requests } = answering()
  const fixture = await open([[DEFECT, 'development']], { reviewer })
  const { store, runs } = fixture
  const plan = comparisonPlan(live())
  const refused = store.add(plan, ['tools'], 'owner')
  expect(() => runs.approve(refused, store.get(refused).planDigest, 'owner')).toThrow(
    'arms_refused'
  )
  const waiting = store.add(plan, [], 'owner')
  expect(() => runs.approve(waiting, 'another-digest', 'owner')).toThrow('plan_changed')
  const small = store.add({ ...plan, repeats: 3 }, [], 'owner')
  expect(() => runs.approve(small, store.get(small).planDigest, 'owner')).toThrow(
    'budget_too_small'
  )
  for (const reviewId of [refused, waiting, small]) {
    expect(await runs.advance(reviewId, () => true)).toBe('ended')
  }
  expect(requests).toEqual([])
  expect(fixture.experiments.list()).toEqual([])
})

it('stops a session that started on another model, and keeps what it cost', async () => {
  const stopped: string[] = []
  const contracts = {
    sessions: 1,
    'sessions.chats': 1,
    'sessions.readOnly': 1,
    'sessions.limits': 1,
    workspaces: 1
  }
  const ports =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a session reviewer uses only these calls of the host.
    {
      contracts,
      sessions: {
        startChat: async () => ({
          status: 'started',
          sessionId: 'chat-1',
          agent: 'claude',
          model: 'another-model',
          startedAt: '2026-12-25T10:00:00.000Z'
        }),
        readChat: async () => ({
          found: true,
          state: 'idle',
          startedAt: '2026-12-25T10:00:00.000Z',
          endedAt: null,
          model: 'another-model',
          cost: { micros: 1200, currency: 'USD', quality: 'estimated', isComplete: true },
          limits: null,
          hasOtherMessages: false,
          newestTurn: null
        }),
        stop: async ({ sessionId }: { sessionId: string }) => {
          stopped.push(sessionId)
          return { status: 'stopped' }
        }
      }
    } as unknown as Context
  const session = sessionReviewer(ports, 'project:shop')
  const fixture = await open([[DEFECT, 'development']], {
    reviewer: {
      ...session,
      start: (request) => session.start({ ...request, hostWorkspaceId: 'folder-1' })
    }
  })
  const reviewId = fixture.approve(comparisonPlan(live()))
  await fixture.runs.advance(reviewId, () => false)

  expect(stopped).toEqual(['chat-1'])
  expect(fixture.store.reviews(reviewId)[0]).toMatchObject({
    state: 'incomplete',
    reason: 'model_differs',
    ran: true,
    spend: { currency: 'USD', micros: '1200', quality: 'estimated' }
  })
  expect(sessionRefusals(contracts)).toEqual([])
  expect(sessionRefusals({ sessions: 1, workspaces: 1 })).toEqual([
    'tools',
    'writes',
    'personal-settings',
    'spend'
  ])
})
