import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandoffPolicy } from '@quirky/plugin-sdk/handoff'
import { recheckReport } from '../../plugins/pipelines/src/replay/recheck-report'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate,
  type Stage
} from './helpers/one-off-pipeline-run'

afterEach(closeOneOffPipelineRuns)

/** A review whose own edit broke the check that an earlier stage had passed. */
async function brokenByReview(review: Partial<Stage> = {}, recheck: Stage['recheck'] = {}) {
  const f = new OneOffPipelineRun()
  await f.start({ gate: { kind: 'reviewer' }, required: true, ...review }, 'Fix the parser.', [
    { id: 'tests', name: 'Tests', prompt: 'Fix it.', required: true, recheck, gate: shellGate }
  ])
  expect((await f.handOver(0)).outcome).toBe('passed')
  await f.tick()
  f.commit = 2
  await f.handOver(1)
  await f.tick()
  expect(f.starts[2]).toMatchObject({ role: 'check' })
  await f.review(2, 'pass')
  f.output = 'FAIL empty input'
  const refused = await f.handOver(2)
  expect(refused.outcome).toBe('failed')
  expect(refused.message).toContain('Tests no longer passes on')
  return f
}

it('asks before another agent repairs the work when the stage has no handoff policy', async () => {
  const f = await brokenByReview()
  expect(f.pendingDecision).toMatchObject({ kind: 'attempts-exhausted' })
  await f.tick()
  expect(f.starts).toHaveLength(3)

  await f.answer('keep-trying')
  expect(f.starts).toHaveLength(4)
  expect(f.starts[3]).toMatchObject({ role: 'work' })
  expect(f.starts[3]?.prompt).toContain('FAIL empty input')
})

it.each([
  ['reports what the repair took by what its agent had inherited', 1, 'reported'],
  ['calls the cost partial when nobody knows which session gave a review', 2, 'partial']
] as const)('%s', async (_name, count, quality) => {
  const policy: HandoffPolicy = 'evidence-only'
  const f = await brokenByReview({ handoff: { policy } })
  expect(f.pendingDecision).toBeUndefined()
  await f.tick()
  expect(f.starts[3]).toMatchObject({ role: 'work' })
  expect(f.starts[3]?.prompt).toContain('FAIL empty input')

  f.commit = 3
  f.output = ''
  await f.handOver(3)
  await f.tick()
  expect(f.starts[4]).toMatchObject({ role: 'check' })
  if (count === 2) {
    await f.engine.recordReviewerVerdict(projectKey, {
      runId: f.runId,
      stageId: 'build',
      bySessionId: 'tool:someone',
      status: 'pass',
      summary: 'Fixed.'
    })
  }
  await f.review(4, 'pass')
  f.runs.history.usage.save(projectKey, [
    {
      cursor: 'review-again',
      sampleId: 'review-again',
      workspaceId: null,
      projectKey,
      sessionId: f.stage.sessions.at(-1)!.sessionId,
      agent: 'claude',
      model: 'sonnet',
      revision: 1,
      capturedAt: f.nowMs,
      micros: '250000',
      currency: 'USD',
      quality: 'reported'
    }
  ])
  expect((await f.handOver(4)).outcome).toBe('passed')

  const { strategies } = recheckReport(f.runs, projectKey, [f.runId])
  expect(strategies.find(({ strategy }) => strategy === policy)).toEqual({
    strategy: policy,
    checks: { count: 1, passed: 1, failed: 0, runnerMs: 1, untimed: 0 },
    rechecks: { passed: 1, failed: 0, unavailable: 0, discarded: 0, interrupted: 0, reused: 0 },
    reviews: {
      count,
      passed: count,
      failed: 0,
      cost: { currency: 'USD', micros: '250000', quality }
    }
  })
})

const EVIDENCE = { handoff: { policy: 'evidence-only' } } as const

it('tells the next agent which commit still passes once a later one was rechecked', async () => {
  const f = await brokenByReview(EVIDENCE)
  const [passed, failed] = f.run.stages.tests!.gateResults
  expect(failed).toMatchObject({ outcome: 'failed' })
  await f.tick()
  expect(f.attempts.at(-1)?.handoff?.checkpoint).toMatchObject({
    id: `commit:${passed?.inputFingerprint}`
  })
})

it('repeats no check for an agent whose start is unconfirmed', async () => {
  const f = await brokenByReview(EVIDENCE)
  await f.tickWithLostReply()
  f.commit = 3
  f.output = ''
  await expect(
    f.engine.advanceStage(projectKey, { runId: f.runId, stageId: 'build' })
  ).rejects.toThrow('stage_worker_unconfirmed')
  expect(f.run.stages.tests!.rechecks).toHaveLength(1)

  // its own report confirms the start, and then asks for the review its repair needs.
  await f.handOver(3)
  expect(f.starts[4]).toEqual(f.starts[3])
  expect(f.run.stages.tests!.rechecks).toHaveLength(1)
  const repair = f.stage.sessions.at(-1)!
  await expect(
    f.engine.recordReviewerVerdict(projectKey, {
      runId: f.runId,
      stageId: 'build',
      bySessionId: repair.sessionId,
      status: 'pass',
      summary: 'Fixed.'
    })
  ).rejects.toThrow('reviewer_is_author')

  await f.tick()
  expect(f.starts[5]).toMatchObject({ role: 'check' })
  await f.review(5, 'pass')
  expect((await f.handOver(5)).outcome).toBe('passed')
  expect(f.run.stages.tests!.rechecks!.at(-1)).toMatchObject({
    outcome: 'passed',
    repairs: [repair.attemptKey]
  })
})

it('keeps one more recheck and a lost start apart', async () => {
  const f = await brokenByReview(EVIDENCE, { max: 1 })
  await f.tick()
  f.commit = 3
  f.output = ''
  await f.handOver(3)
  await f.tick()
  await f.review(4, 'pass')
  expect((await f.handOver(4)).outcome).toBe('needs-approval')
  expect(f.pendingDecision).toMatchObject({ kind: 'rechecks-exhausted', covers: ['tests'] })
  await f.tick()
  expect(f.starts).toHaveLength(5)

  f.workstreams.faults.failNextStartWorkerWithTimeout = true
  await f.answer('retry')
  expect(f.stage.startingHandoff).toMatchObject({ unanswered: true })
  await expect(
    f.engine.advanceStage(projectKey, { runId: f.runId, stageId: 'build' })
  ).rejects.toThrow('stage_worker_unconfirmed')
  expect(f.run.stages.tests!.rechecks).toHaveLength(1)

  await f.tick()
  await f.handOver(f.starts.length - 1)
  await f.tick()
  await f.review(f.starts.length - 1, 'pass')
  expect((await f.handOver(f.starts.length - 1)).outcome).toBe('passed')
  expect(f.run.stages.tests!.rechecks!.map(({ outcome }) => outcome)).toEqual(['failed', 'passed'])
})

describe('what a repair agent is told about the checks before its stage', () => {
  it('is not pointed at a commit that an earlier required check failed on', async () => {
    const f = new OneOffPipelineRun()
    const checked = { prompt: 'Fix it.', required: true, recheck: {}, gate: shellGate }
    await f.start({ gate: { kind: 'reviewer' }, required: true, ...EVIDENCE }, 'Fix the parser.', [
      { id: 'tests', name: 'Tests', ...checked },
      { id: 'lint', name: 'Lint', ...checked }
    ])
    await f.handOver(0)
    await f.tick()
    await f.handOver(1)
    await f.tick()
    const passedAt = f.run.stages.tests!.gateResults[0]!.inputFingerprint
    f.commit = 2
    await f.handOver(2)
    await f.tick()
    await f.review(3, 'pass')
    const outputs = ['FAIL empty input', '']
    f.beforeCheck = () => {
      f.output = outputs.shift() ?? ''
    }
    expect((await f.handOver(3)).outcome).toBe('failed')
    expect(f.run.stages.lint!.rechecks).toMatchObject([{ outcome: 'passed' }])

    await f.tick()
    expect(f.starts[4]?.prompt).toContain('FAIL empty input')
    expect(f.attempts.at(-1)?.handoff?.checkpoint).toMatchObject({ id: `commit:${passedAt}` })
  })

  /** Uncommitted work under a policy that fails the stage, so no check runs again. */
  const leftUncommitted = async (build: Partial<Stage>) => {
    const f = new OneOffPipelineRun()
    await f.start({ required: true, ...build }, 'Fix the parser.', [
      {
        id: 'tests',
        name: 'Tests',
        prompt: 'Fix it.',
        required: true,
        recheck: { unavailable: 'fail' },
        gate: shellGate
      }
    ])
    await f.handOver(0)
    await f.tick()
    f.uncommitted = ['notes.md']
    expect((await f.handOver(1)).outcome).toBe('failed')
    expect(f.run.stages.tests!.rechecks).toBeUndefined()
    return f
  }
  const WHY = "Quirky can't confirm that Tests still passes on fix/parser"

  it('never calls a check that did not run again a verified failure', async () => {
    const f = await leftUncommitted({ gate: { ...shellGate, attempts: 3 }, ...EVIDENCE })
    await f.tick()
    const prompt = f.starts[2]?.prompt
    expect(prompt).toContain(WHY)
    expect(prompt).not.toContain('Failures the host verified')
    expect(prompt).not.toContain('no longer passes')
  })

  it('never says that work broke a check that did not run again', async () => {
    const f = await leftUncommitted({})
    await f.answer('keep-trying')
    const prompt = f.starts[2]?.prompt
    expect(prompt).toContain(WHY)
    expect(prompt).not.toContain('It broke')
  })
})

it('leaves an optional stage that lost its agents to the owner while a required check fails', async () => {
  const f = await brokenByReview({
    ...EVIDENCE,
    required: false,
    limits: {
      softMinutes: 30,
      hardMinutes: 90,
      idleMinutes: 20,
      noProgressMinutes: 20,
      relaunches: 0
    }
  })
  await f.tick()
  const asked = vi.spyOn(f.scope, 'requestDecision')
  f.loseSession()
  await f.tick()
  expect(f.pendingDecision).toMatchObject({ kind: 'relaunches-exhausted', covers: ['tests'] })
  expect(asked.mock.lastCall?.[1]).toMatchObject({
    floor: 'required-stage',
    body: expect.stringContaining('Tests no longer passes on')
  })
})
