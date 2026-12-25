import { afterEach, expect, it } from 'vitest'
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
async function brokenByReview(review: Partial<Stage> = {}) {
  const f = new OneOffPipelineRun()
  await f.start({ gate: { kind: 'reviewer' }, required: true, ...review }, 'Fix the parser.', [
    { id: 'tests', name: 'Tests', prompt: 'Fix it.', required: true, recheck: {}, gate: shellGate }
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

it('reports what the repair took by what its agent had inherited', async () => {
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
      count: 1,
      passed: 1,
      failed: 0,
      cost: { currency: 'USD', micros: '250000', quality: 'reported' }
    }
  })
})
