import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallFault } from '../experiments/scripted-trials.fixture'
import {
  CANDIDATE,
  configuration,
  deployment,
  GRACE,
  outcomeOf,
  PRIOR,
  selection,
  sha,
  START
} from './deployment-fixtures'
import { replayDeployment } from './deployment-lifecycle'
import {
  candidateOf,
  codesOf,
  DeploymentScene,
  failedCheck,
  MINUTE,
  NEXT,
  orDead
} from './deployment-scene.fixture'
import type { LiveOutcome } from './live-outcome'
import { selectionRequestSchema } from './selection-owner'

let scene: DeploymentScene

beforeEach(() => {
  scene = new DeploymentScene()
})
afterEach(() => {
  vi.useRealTimers()
  scene.db.close()
})

const loseOnce = (fault: CallFault) => {
  const lost = [fault]
  scene.owner.faultOf = (call) => (call === 'apply' ? (lost.pop() ?? null) : null)
}

describe('one promotion on top of another', () => {
  const both = async () => {
    const first = await scene.promoted()
    const second = await scene.promoted('create-2', ...scene.onTopOf(CANDIDATE, NEXT))
    await first.check()
    expect(first.phase()).toBe('promoted')
    return { first, second }
  }
  const fail = ({ key }: { key: { stateId: string } }) =>
    scene.correct(scene.drawnIn('candidate', key.stateId)[0])

  it('does not return to a candidate that did harm in the meantime', async () => {
    const { first, second } = await both()
    fail(first)
    await first.check()
    expect(first.codes()).toContain('critical_regression')
    expect(scene.owner.selection.active).toEqual(NEXT)
    second.stop()
    await second.check()
    expect(second.phase()).toBe('rolled-back')
    expect(scene.owner.selection.active).toEqual(PRIOR)
    const { deployment: record, history } = second.read().lifecycle
    expect(
      replayDeployment(
        record,
        history.map(({ event }) => event)
      )
    ).toEqual(second.read().lifecycle)
  })

  it('returns to the one below while it still stands, and watches it again', async () => {
    const { first, second } = await both()
    second.stop()
    await second.check()
    expect(scene.owner.selection.active).toEqual(CANDIDATE)
    fail(first)
    await first.check()
    expect(scene.owner.selection.active).toEqual(PRIOR)
  })

  it.each<CallFault>(['lose-request', 'lose-answer'])(
    'also takes it back when it fails while the restore is under way: %s',
    async (fault) => {
      const { first, second } = await both()
      loseOnce(fault)
      second.stop()
      await second.check()
      fail(first)
      for (let step = 0; step < 3; step += 1) {
        await first.wait()
        await second.wait()
      }
      expect([first.phase(), second.phase()]).toEqual(['rolled-back', 'rolled-back'])
      expect(scene.owner.selection.active).toEqual(PRIOR)
    }
  )

  it('ends when a person puts another candidate back that nothing was built on', async () => {
    const { first, second } = await both()
    scene.owner.edit(CANDIDATE)
    await second.check()
    expect(second.phase()).toBe('rolled-back')
    expect(second.codes()).toContain('selection_edited_elsewhere')
    await first.check()
    expect(first.phase()).toBe('promoted')
    const draft = configuration('f', 'd')
    scene.open('create-3', { candidate: candidateOf(draft) })
    scene.owner.edit(draft)
    await first.check()
    expect(first.phase()).toBe('rolled-back')
    expect(scene.owner.selection.active).toEqual(draft)
  })

  it('stays when its reading is older than the end of the one on top', async () => {
    const { first, second } = await both()
    const { read } = scene.owner
    const old = await scene.owner.read({
      cohortKey: selection.cohortKey,
      deploymentId: first.key.stateId,
      commandId: null,
      known: first.read().lifecycle.assignments.length
    })
    second.stop()
    await second.check()
    scene.owner.read = () => Promise.resolve(old)
    await first.check()
    scene.owner.read = read
    expect(first.phase()).toBe('promoted')
  })
})

describe('what the outcome source says', () => {
  it('takes in the outcomes it can read and names the others', async () => {
    const trial = await scene.running()
    const [failed, garbled] = [
      scene.owner.startRunIn('candidate'),
      scene.owner.startRunIn('candidate')
    ]
    const reported: LiveOutcome[] = JSON.parse(
      JSON.stringify([
        { ...outcomeOf(garbled.runId, START), status: 'reopened' },
        outcomeOf(failed.runId, START, failedCheck)
      ])
    )
    scene.outcomes = { read: () => Promise.resolve(reported) }
    const { problems } = await trial.check()
    expect(problems).toMatchObject([{ code: 'outcomes_unreadable', evidenceIds: [garbled.runId] }])
    expect(trial.codes()).toContain('critical_regression')
  })

  it('says so when the source is down', async () => {
    const trial = await scene.running()
    scene.owner.startRunIn('candidate')
    scene.outcomes = { read: () => Promise.reject(new Error('down')) }
    expect(codesOf({ reasons: (await trial.check()).problems })).toEqual(['outcomes_unreachable'])
  })

  it('sends a restore at once, and ends a trial, while the source never answers', async () => {
    const stopped = await scene.running()
    scene.owner.startRunIn('candidate')
    await stopped.check()
    scene.outcomes = { read: () => new Promise(() => {}) }
    stopped.stop()
    await orDead(stopped.check())
    expect(scene.owner.selection.trialDeploymentId).toBeNull()

    scene.db.close()
    scene = new DeploymentScene()
    const trial = await scene.running()
    scene.owner.startRunIn('candidate')
    scene.outcomes = { read: () => new Promise(() => {}) }
    scene.owner.providers = sha('9')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const checking = trial.check()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(codesOf({ reasons: (await checking).problems })).toEqual(['outcomes_unreachable'])
    expect(trial.phase()).toBe('rolled-back')
  })
})

describe('a request that is late', () => {
  it('starts no trial that can not finish any more', async () => {
    const trial = scene.open()
    trial.approve('limited')
    loseOnce('lose-request')
    await trial.start()
    const start = selectionRequestSchema.parse(trial.sends()[0].request)
    scene.owner.now = deployment.exposure.endsAt - GRACE
    expect(scene.owner.deliver(start)).toMatchObject({ status: 'refused' })
    await trial.check()
    expect(trial.codes()).toContain('exposure_too_short')
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.selection.trialDeploymentId).toBeNull()
  })

  it('promotes nothing under an approval that has run out', async () => {
    const trial = await scene.promotable()
    trial.approve('promotion', { expiresAt: scene.owner.now + MINUTE })
    loseOnce('lose-request')
    await trial.promote()
    const { request } = trial.sends().at(-1) ?? {}
    await trial.wait(2 * MINUTE)
    expect(trial.codes()).toContain('approval_expired')
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.selection).toMatchObject({ active: PRIOR, trialDeploymentId: null })
    expect(scene.owner.deliver(selectionRequestSchema.parse(request)).status).not.toBe('applied')
  })
})

describe('the review of candidate runs', () => {
  const exposure = { ...deployment.exposure, maximumUnreviewed: 2 }
  const start = async () => {
    const trial = await scene.running('create-1', { exposure })
    return {
      trial,
      runs: [scene.owner.startRunIn('candidate'), scene.owner.startRunIn('candidate')]
    }
  }
  const pass = ({ runId }: { runId: string }) =>
    scene.owner.outcomes.set(runId, outcomeOf(runId, scene.owner.now, { status: 'pending' }))
  const isPaused = () =>
    scene.owner.startRun(`task-${scene.owner.drawn.length}`)?.reasons[0].code ===
    'review_outstanding'

  it('pauses both arms until the checks of earlier runs were read, and never after a failure', async () => {
    const { trial, runs } = await start()
    expect(isPaused()).toBe(true)
    await trial.check()
    expect(isPaused()).toBe(true)
    pass(runs[0])
    await trial.check()
    while (!isPaused()) {
      expect(scene.drawnIn('candidate').length).toBeLessThanOrEqual(3)
    }
    expect(scene.drawnIn('candidate')).toHaveLength(3)
    scene.owner.outcomes.set(runs[1].runId, outcomeOf(runs[1].runId, START, failedCheck))
    await trial.check()
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.startRun('later')).toBeNull()
  })

  it.each<CallFault>(['lose-request', 'lose-answer', 'hang-before', 'hang-after'])(
    'tells the owner the same count until it answers: %s',
    async (fault) => {
      const { trial, runs } = await start()
      pass(runs[0])
      const lost = [fault]
      scene.owner.faultOf = (call) => (call === 'review' ? (lost.pop() ?? null) : null)
      await orDead(trial.check())
      const last = () => trial.sends().at(-1)
      expect(last()).toMatchObject({ kind: 'review-count', status: 'unknown', failures: 1 })
      scene.restart()
      await trial.wait()
      expect(last()).toMatchObject({ status: 'closed', request: { reviewedRuns: 1 } })
      expect(trial.sends()).toHaveLength(2)
      expect(isPaused()).toBe(false)
    }
  )
})

describe('what the owner reports', () => {
  it('ends a trial whose spent and held money reach the cap', async () => {
    const trial = await scene.running()
    scene.owner.spend = {
      costMicros: { spent: 900_000, held: 5_000_000 },
      activeMs: { spent: 0, held: 0 }
    }
    await trial.check()
    expect(trial.codes()).toContain('budget_exceeded')
    expect(trial.phase()).toBe('rolled-back')
  })

  it('draws no more runs by itself once the approved money is gone', async () => {
    await scene.running()
    scene.owner.spend = {
      costMicros: { spent: 900_000, held: 100_000 },
      activeMs: { spent: 0, held: 0 }
    }
    expect(scene.owner.startRun('task-1')).toMatchObject({
      arm: 'excluded',
      reasons: [{ code: 'budget_exceeded' }]
    })
  })

  it('ends a promotion whatever older record of the cohort is damaged', async () => {
    const older = scene.open('create-0', { candidate: candidateOf(configuration('f', 'd')) })
    const trial = await scene.promoted()
    scene.damage(older.key)
    scene.owner.providers = sha('9')
    await trial.check()
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.selection.active).toEqual(PRIOR)
  })

  it('still ends a trial when the selection went back to an earlier revision', async () => {
    const trial = await scene.running()
    scene.owner.selection = { ...selection, revision: 0 }
    expect(codesOf({ reasons: (await trial.check()).problems })).toEqual(['selection_stale'])
    expect(trial.phase()).toBe('limited')
    scene.owner.now = deployment.exposure.endsAt
    await trial.check()
    expect(trial.codes()).toContain('exposure_ended')
    await trial.wait()
    expect(trial.phase()).toBe('rolled-back')
  })

  it('sends a restore again that is planned a second time on the same revision', async () => {
    const trial = await scene.running()
    const { selection: before } = scene.owner
    trial.stop()
    scene.owner.edit(PRIOR)
    loseOnce('lose-request')
    await trial.check()
    expect(trial.phase()).toBe('rolling-back')
    scene.owner.selection = before
    await trial.wait()
    expect(trial.phase()).toBe('rolled-back')
    expect(scene.owner.selection.trialDeploymentId).toBeNull()
  })

  it('stops on a failure whatever ID the screen gave an earlier action', async () => {
    const trial = scene.open()
    trial.approve('limited')
    await trial.start(undefined, { ...trial.action(), operationId: 'step:5' })
    const { runId } = scene.owner.startRunIn('candidate')
    scene.owner.outcomes.set(runId, outcomeOf(runId, scene.owner.now, failedCheck))
    await trial.check()
    expect(trial.codes()).toContain('critical_regression')
  })
})
