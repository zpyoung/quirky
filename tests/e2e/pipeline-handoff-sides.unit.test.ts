import type { HandoffPolicy } from '@quirky/plugin-sdk/handoff'
import { afterEach, describe, expect, it } from 'vitest'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  shellGate,
  type Stage
} from './helpers/one-off-pipeline-run'

const LIMITS = {
  softMinutes: 30,
  hardMinutes: 60,
  idleMinutes: 10,
  noProgressMinutes: 20,
  relaunches: 1
}
const REJECTION = 'Empty input still fails.'

afterEach(closeOneOffPipelineRuns)

const roles = (f: OneOffPipelineRun) => f.stage.sessions.map(({ role }) => role)

/** A reviewer first, then a fixer that alone has a handoff unless the stage gives both one. */
function reviewThenFix(policy: HandoffPolicy, more: Partial<Stage> = {}): Partial<Stage> {
  return {
    gate: { kind: 'reviewer' },
    rounds: {
      mode: 'check-then-fix',
      max: 5,
      check: { prompt: 'Review it.' },
      fix: { handoff: { policy } }
    },
    ...more
  }
}

describe('a stage whose fixer alone has a handoff', () => {
  it.each(['confirmed', 'unconfirmed'] as const)(
    'passes on the summary and finding names of a %s reviewer as evidence, and no details',
    async (start) => {
      const f = new OneOffPipelineRun()
      if (start === 'unconfirmed') {
        await f.start(reviewThenFix('evidence-only'))
        await f.reject(0, 'First.')
        await f.handOver(0)
        await f.tick()
        await f.handOver(1)
        await f.tickWithLostReply()
      } else {
        await f.start(reviewThenFix('evidence-only'))
      }
      const reviewer = f.starts.length - 1
      await f.reject(reviewer, REJECTION, [{ id: 'empty-input', expected: 'SECRET-DETAIL' }])
      await f.handOver(reviewer)
      await f.tick()
      await f.tick()
      const fixer = f.starts.at(-1)
      expect(fixer?.role).toBe('fix')
      expect(fixer?.prompt).toMatch(
        /Failures the host verified[\s\S]*Empty input still fails\.\nFound: empty-input/
      )
      expect(fixer?.prompt).not.toContain('SECRET-DETAIL')
    }
  )

  it('stops replacing a reviewer that is lost again and again at the relaunch limit', async () => {
    const f = new OneOffPipelineRun()
    await f.start(reviewThenFix('clean', { limits: LIMITS }))
    for (let lost = 0; lost < 4; lost += 1) {
      f.loseSession()
      await f.tick()
    }
    expect(f.starts).toHaveLength(2)
    expect(f.stage.relaunches).toBe(1)
    expect(f.pendingDecision?.kind).toBe('relaunches-exhausted')
    await f.answer('allow-more')
    expect(f.starts).toHaveLength(3)
  })

  it('goes on to the fixer after a reviewer that reported before its start was confirmed', async () => {
    const f = new OneOffPipelineRun()
    await f.start(reviewThenFix('evidence-only'))
    await f.reject(0, 'First.')
    await f.handOver(0)
    await f.tick()
    await f.handOver(1)
    await f.tickWithLostReply()
    await f.reject(2, REJECTION)
    await f.handOver(2)
    await f.tick()
    expect(f.starts[3]).toEqual(f.starts[2])
    expect(f.stage.sessions.at(-1)).toMatchObject({ role: 'check', attempt: 2, round: 1 })
    await f.tick()
    expect(roles(f)).toEqual(['check', 'fix', 'check', 'fix'])
  })
})

it('goes on to the reviewer after a fixer that followed a reviewer kept without a verdict', async () => {
  const f = new OneOffPipelineRun()
  await f.start({
    gate: { kind: 'reviewer' },
    handoff: { policy: 'continue' },
    rounds: { mode: 'check-then-fix', max: 1, check: { prompt: 'Review it.' }, fix: {} }
  })
  await f.handOver(0)
  await f.tick()
  expect(f.stage.keptSession).toMatchObject({ attempts: 1 })
  await f.reject(0, REJECTION)
  await f.answer('more-rounds')
  await f.handOver(1)
  expect(f.stage.attempts).toBe(1)
  await f.tick()
  await f.tick()
  expect(roles(f)).toEqual(['check', 'fix', 'check'])
})

describe('the rounds of a stage with a handoff', () => {
  it('uses up no round for a reviewer that was lost before its verdict', async () => {
    const f = new OneOffPipelineRun()
    const both = reviewThenFix('evidence-only', { handoff: { policy: 'evidence-only' } })
    await f.start({
      ...both,
      rounds: { mode: 'check-then-fix', max: 2, check: { prompt: 'Review it.' }, fix: {} }
    })
    f.loseSession()
    await f.tick()
    await f.reject(1, REJECTION)
    expect(f.stage.verdicts.map(({ round }) => round)).toEqual([0])
    expect(f.pendingDecision).toBeUndefined()
    await f.handOver(1)
    await f.tick()
    expect(roles(f)).toEqual(['check', 'check', 'fix'])
  })

  it('has the work of an unconfirmed author reviewed instead of judged by the old rejection', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ gate: { kind: 'reviewer' }, handoff: { policy: 'evidence-only' } })
    await f.handOver(0)
    await f.tick()
    await f.reject(1, REJECTION)
    await f.handOver(1)
    await f.tickWithLostReply()
    f.commit += 1
    await f.handOver(2)
    expect(f.stage.gateResults.at(-1)).toMatchObject({ reason: 'missing_verdict', round: 1 })
    expect(f.stage.attempts).toBe(1)
    await f.tick()
    await f.tick()
    expect(roles(f)).toEqual(['work', 'check', 'work', 'check'])
    expect(f.stage).toMatchObject({ round: 1, attempts: 1 })
    await f.review(f.starts.length - 1, 'pass')
    expect((await f.handOver(f.starts.length - 1)).outcome).toBe('passed')
  })

  it('has the first work reviewed after its author reported before its start was confirmed', async () => {
    const f = new OneOffPipelineRun()
    f.workstreams.faults.failNextStartWorkerWithTimeout = true
    await f.start({ gate: { kind: 'reviewer' }, handoff: { policy: 'clean' } })
    expect(f.stage.sessions).toHaveLength(0)
    await f.handOver(0)
    await f.tick()
    await f.tick()
    expect(roles(f)).toEqual(['work', 'check'])
    expect(f.stage.attempts).toBe(0)
  })

  it.each(['before', 'while'] as const)(
    'opens one round for a start that is refused %s the old agent hands over again',
    async (when) => {
      const f = new OneOffPipelineRun()
      await f.start({ gate: { kind: 'reviewer' }, handoff: { policy: 'evidence-only' } })
      await f.handOver(0)
      await f.tick()
      await f.reject(1, REJECTION)
      await f.handOver(1)
      f.workstreams.faults.peerOfflineHostIds = new Set([f.starts[0]?.hostId ?? ''])
      if (when === 'while') {
        const { startWorker } = f.scope
        f.scope.startWorker = async (project, request) => {
          f.scope.startWorker = startWorker
          const refused = await startWorker(project, request)
          const { run } = f
          run.revision += 1
          f.runs.commitRun(run)
          return refused
        }
      }
      await f.tick()
      expect(f.stage).toMatchObject({ round: 0, attempts: 1 })
      expect(f.stage.startingHandoff).not.toHaveProperty('unanswered')
      f.scope.startWorker = async (_, request) => {
        f.starts.push(request)
        return {
          status: 'started',
          operationId: request.operationId,
          sessionId: 'sess_later',
          surface: 'chat',
          agent: 'claude',
          model: null,
          startedAt: new Date(f.nowMs).toISOString()
        }
      }
      await f.tick()
      expect(f.stage).toMatchObject({ round: 1, attempts: 1 })
      expect(f.stage.sessions.at(-1)).toMatchObject({ role: 'work', attempt: 2 })
    }
  )

  it('repeats an unconfirmed start instead of keeping the agent it replaced', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'adaptive' }, gate: { ...shellGate, attempts: 9 } })
    f.output = 'one failure'
    await f.handOver(0)
    f.sources.advice = async () => ({ policy: 'clean', reason: 'repeated_failure' })
    await f.tickWithLostReply()
    f.sources.advice = async () => null
    await f.tick()
    expect(f.starts[2]).toEqual(f.starts[1])
    expect(f.stage.sessions).toHaveLength(2)
    expect(f.stage.keptSession).toBeUndefined()
  })
})
