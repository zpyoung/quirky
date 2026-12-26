import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { evaluationVerdictSchema } from '../evidence/evaluation-verdict'
import { decisionReason, type Actor } from '../evidence/evidence-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import { correctRepair, fixtureCases, fixturePlan, scored, trialCost } from './experiment-fixtures'
import type { ExperimentPlan, PlannedMetric } from './experiment-plan'
import { openRun } from './experiment-run'
import { advanceExperiment, cancelExperiment, openExperiment } from './experiment-runner'
import { ScriptedTrials, type CallFault } from './scripted-trials.fixture'
import { experimentUsage } from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'
import { trialSendSchema, type LaunchReply } from './trial-ports'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

const PROJECT = 'folder:/work'
const POLL_MS = 15_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const FOREVER = 1_000 * HOUR
/** The fixture's trial timeout and ten minutes. */
const GIVE_UP_MS = 10_000 + 10 * MINUTE

const evaluator: Actor = { kind: 'plugin', id: 'evaluator' }
const cancelled = decisionReason('user_cancelled')

let db: EvaluationsDb
let records: EvaluationRecords

beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
})
afterEach(() => db.close())

function limits(experiment: number, perArm: number): ExperimentPlan['limits'] {
  const planned = fixturePlan().limits
  return {
    ...planned,
    experiment: { ...planned.experiment, concurrency: experiment },
    perArm: { ...planned.perArm, concurrency: perArm }
  }
}

let operations = 0

const open = (
  change: Partial<ExperimentPlan> = {},
  { operationId = `open-${(operations += 1)}`, projectKey = PROJECT, enforcesLimits = true } = {}
) =>
  openExperiment(
    records,
    { enforcesLimits, nature: 'simulated' },
    { projectKey, operationId, draft: fixturePlan(change) },
    1
  )

function start(change: Partial<ExperimentPlan> = {}) {
  const opened = open(change)
  const loaded = opened.ok ? openRun(records, opened.key) : null
  if (!opened.ok || loaded === null) {
    throw new Error('experiment_not_opened')
  }
  const { key, digest } = opened
  const { frozen } = loaded.run
  const trials = new ScriptedTrials(frozen)
  let steps = 0
  const advance = (store = records) => {
    steps += 1
    // no real time passes, so a test timeout couldn't end a loop that waits for nothing
    if (steps > 2_000) {
      throw new Error('experiment_still_waiting')
    }
    return advanceExperiment(store, { launcher: trials, scorer: trials, evaluator }, key, {
      now: () => trials.now,
      deadline: Infinity
    })
  }
  const wait = (ms = POLL_MS) => {
    trials.now += ms
    return advance()
  }
  const ledger = () => trialLedgerSchema.parse(records.state(key)?.state)
  const verdicts = () =>
    z
      .array(z.string())
      .parse(records.document(PROJECT, 'experiment-verdicts', digest) ?? [])
      .map((id) => evaluationVerdictSchema.parse(records.document(PROJECT, 'verdict', id)))
  return {
    key,
    frozen,
    trials,
    advance,
    wait,
    ledger,
    verdicts,
    schedule: buildTrialSchedule(frozen),
    sends: () => records.sends(key),
    states: () => Object.values(ledger().trials).map(({ state }) => state),
    codes: () => verdicts()[0].reasons.map(({ code }) => code),
    async finish(step = POLL_MS) {
      while ((await wait(step)) !== 'closed') {
        // each step moves the clock
      }
    }
  }
}

type Experiment = ReturnType<typeof start>

/** Fails the first call of one kind. */
function failOnce({ trials }: Experiment, call: string, fault: CallFault) {
  let isDone = false
  trials.faultOf = (name) => {
    if (isDone || name !== call) {
      return null
    }
    isDone = true
    return fault
  }
}

/** A dead step never answers, so the next one starts while it is still waiting. */
async function untilDeadOrDone(step: Promise<unknown>): Promise<unknown> {
  return Promise.race([
    step.then(
      () => null,
      (error: unknown) => error
    ),
    new Promise((resolve) => setImmediate(() => resolve('dead')))
  ])
}

function expectSound({ trials, frozen }: Experiment) {
  const started = [...trials.runs.values()].map(({ trial }) => trial.operationId)
  expect(new Set(started).size).toBe(started.length)
  expect(trials.mostAtOnce).toBeLessThanOrEqual(frozen.plan.limits.experiment.concurrency)
}

const outcomeOf = (experiment: Experiment) => ({
  runs: experiment.trials.runs.size,
  states: experiment.states(),
  spent: experimentUsage(experiment.ledger())?.spentMicros,
  held: experimentUsage(experiment.ledger())?.heldMicros,
  outcomes: experiment.verdicts().map(({ outcome, coverage }) => ({ outcome, coverage }))
})

describe('a crash at any point', () => {
  const undisturbed = {
    runs: 6,
    states: Array.from({ length: 6 }, () => 'recorded'),
    spent: 600,
    held: 0,
    outcomes: [{ outcome: 'inconclusive', coverage: expect.objectContaining({ completePairs: 3 }) }]
  }

  it.each<CallFault>(['lose-request', 'lose-answer', 'hang-before', 'hang-after'])(
    'runs and charges every trial once after any call ends as %s',
    async (fault) => {
      for (let failing = 1; ; failing += 1) {
        const experiment = start()
        let hasFailed = false
        experiment.trials.faultOf = (_, index) => {
          hasFailed ||= index === failing
          return index === failing ? fault : null
        }
        while (experiment.verdicts().length === 0 && !hasFailed) {
          await untilDeadOrDone(experiment.wait())
        }
        if (!hasFailed) {
          expect(failing).toBeGreaterThan(18)
          return
        }
        await experiment.finish()
        expect(outcomeOf(experiment)).toEqual(undisturbed)
        expectSound(experiment)
      }
    }
  )

  it.each(['before', 'after'])(
    'reports a database error %s any commit and then goes on',
    async (moment) => {
      for (let failing = 1; ; failing += 1) {
        const experiment = start()
        let count = 0
        const broken = readableRecords({
          db: db.db,
          transaction: (work) => {
            count += 1
            if (count === failing && moment === 'before') {
              throw new Error('disk_full')
            }
            const result = db.transaction(work)
            if (count === failing) {
              throw new Error('disk_full')
            }
            return result
          }
        })
        while (experiment.verdicts().length === 0 && count < failing) {
          experiment.trials.now += POLL_MS
          const problem = await untilDeadOrDone(experiment.advance(broken))
          expect(problem).toEqual(count < failing ? null : new Error('disk_full'))
        }
        if (count < failing) {
          expect(failing).toBeGreaterThan(24)
          return
        }
        await experiment.finish()
        expect(outcomeOf(experiment)).toEqual(undisturbed)
        expectSound(experiment)
      }
    }
  )

  it('finishes the open pair first after a restart', async () => {
    const experiment = start({ limits: limits(1, 1) })
    const { trials, schedule } = experiment
    failOnce(experiment, 'start', 'hang-after')
    await untilDeadOrDone(experiment.advance())
    await experiment.finish()
    expect([...trials.runs.values()].map(({ trial }) => trial)).toEqual(schedule)
    expectSound(experiment)
  })

  it('finds its receipt after the provider restarts from its saved receipts', async () => {
    const experiment = start({ cases: fixtureCases(1), limits: limits(1, 1) })
    failOnce(experiment, 'start', 'hang-after')
    await untilDeadOrDone(experiment.advance())
    const saved: unknown = JSON.parse(JSON.stringify(experiment.trials.snapshot()))
    const revived = ScriptedTrials.afterRestart(experiment.frozen, saved)
    const [send] = experiment.sends()
    expect(await revived.find(send.operationId)).toEqual({
      status: 'started',
      reference: 'run-1'
    })
    let result = 'waiting'
    for (let steps = 0; result !== 'closed'; steps += 1) {
      if (steps > 2000) {
        throw new Error('experiment_still_waiting')
      }
      revived.now += POLL_MS
      result = await advanceExperiment(
        records,
        { launcher: revived, scorer: revived, evaluator },
        experiment.key,
        { now: () => revived.now, deadline: Infinity }
      )
    }
    expect(revived.starts).toHaveLength(2)
    expect(revived.runs.size).toBe(2)
    expect(experiment.verdicts()).toHaveLength(1)
  })

  it('starts each trial once when two callers advance the same experiment', async () => {
    const experiment = start()
    const { trials, advance } = experiment
    for (let count = 0; count < 20; count += 1) {
      trials.now += POLL_MS
      await Promise.all([advance(), advance()])
    }
    expect(trials.starts).toHaveLength(6)
    expect(outcomeOf(experiment)).toEqual(undisturbed)
    expectSound(experiment)
  })
})

describe('a launch without an answer', () => {
  const alone = { cases: fixtureCases(1), limits: limits(1, 1) }

  it('is looked up after a minute and sent again under the same ID', async () => {
    const experiment = start(alone)
    const { trials, wait } = experiment
    failOnce(experiment, 'start', 'lose-request')
    await experiment.advance()
    await wait(MINUTE - 1)
    expect(trials.starts).toEqual([])
    await wait(1)
    const [{ operationId }] = experiment.sends()
    expect(trials.starts).toEqual([operationId])
    await experiment.finish()
    expect(trials.starts).toHaveLength(2)
  })

  it('does not run twice when the request arrives after the lookup', async () => {
    const experiment = start(alone)
    const { trials, wait } = experiment
    failOnce(experiment, 'start', 'hang-before')
    await untilDeadOrDone(experiment.advance())
    const request = trialSendSchema.parse(experiment.sends()[0].request)
    await wait(MINUTE)
    trials.deliver(request)
    await experiment.finish()
    expect(outcomeOf(experiment)).toMatchObject({ runs: 2, spent: 200 })
    expectSound(experiment)
  })

  it('is not sent again after a cancel, until the expired request is refused for good', async () => {
    const experiment = start(alone)
    const { trials, key, wait } = experiment
    failOnce(experiment, 'start', 'lose-request')
    await experiment.advance()
    expect(cancelExperiment(records, key, cancelled, trials.now)).toEqual({ ok: true })
    await wait(MINUTE)
    await wait(3 * MINUTE)
    expect(trials.starts).toEqual([])
    await experiment.finish()
    expect(trials.starts).toHaveLength(1)
    expect(trials.now).toBeGreaterThan(1_000_000 + 5 * MINUTE)
    expect(outcomeOf(experiment)).toMatchObject({
      runs: 0,
      states: ['cancelled', 'cancelled'],
      held: 0
    })
  })

  it('is not sent again before it expires when its arm was stopped', async () => {
    const experiment = start({ limits: limits(4, 2), stopArmAfterViolations: 1 })
    const { trials, wait } = experiment
    failOnce(experiment, 'start', 'lose-request')
    trials.scriptOf = () => ({
      result: { constraints: [{ id: 'permissions', status: 'failed', reason: null }] }
    })
    await experiment.advance()
    const [lost] = experiment.sends()
    await wait()
    expect(Object.keys(experiment.ledger().stoppedArms)).toHaveLength(2)
    await wait(MINUTE)
    expect(trials.starts).not.toContain(lost.operationId)
    await experiment.finish()
    expect(experiment.ledger().trials[lost.subjectId].state).toBe('cancelled')
    expect([...trials.runs.keys()]).not.toContain(lost.operationId)
  })

  it('gets a new ID only after the launcher refused the expired one', async () => {
    const experiment = start(alone)
    const { trials } = experiment
    failOnce(experiment, 'start', 'lose-request')
    await experiment.advance()
    await experiment.wait(6 * MINUTE)
    const [expired] = experiment.sends()
    expect(trials.starts).toEqual([expired.operationId])
    expect(expired.status).toBe('closed')
    await experiment.finish()
    expect(trials.starts[1]).toBe(expired.operationId.replace(/:a1$/, ':a2'))
    expect(outcomeOf(experiment)).toMatchObject({ runs: 2, spent: 200 })
    expectSound(experiment)
  })

  it('is left out in the end, keeps its slot, and is stopped when it turns up', async () => {
    const experiment = start({ cases: fixtureCases(2), limits: limits(2, 1) })
    const { trials, schedule, wait } = experiment
    const [stray] = schedule
    let isSilent = true
    trials.scriptOf = ({ operationId }) =>
      operationId === stray.operationId ? { durationMs: FOREVER, costMicros: 700 } : {}
    trials.faultOf = (call, index) =>
      (call === 'start' && index === 1) || (call === 'find' && isSilent) ? 'lose-answer' : null
    await experiment.advance()
    const givesUpAt = trials.now + GIVE_UP_MS
    while (trials.now + MINUTE < givesUpAt) {
      await wait(MINUTE)
    }
    expect(experiment.ledger().trials[stray.operationId].state).toBe('dispatched')
    for (let count = 0; count < 20; count += 1) {
      await wait(MINUTE)
    }
    expect(experiment.ledger().trials[stray.operationId]).toMatchObject({
      state: 'omitted',
      reason: { code: 'launch_unknown' }
    })
    const inItsArm = () =>
      [...trials.runs.values()].filter(({ trial }) => trial.armId === stray.armId)
    expect(inItsArm()).toHaveLength(1)
    expect(experimentUsage(experiment.ledger())?.heldMicros).toBe(1_000)

    isSilent = false
    await experiment.finish()
    expect(trials.stops).toHaveLength(1)
    expect(inItsArm()).toHaveLength(2)
    expect(experimentUsage(experiment.ledger())).toMatchObject({
      spentMicros: 1_000,
      heldMicros: 0
    })
    expect(experiment.verdicts()[0].coverage).toMatchObject({ completePairs: 1, omittedPairs: 1 })
    expectSound(experiment)
  })

  it('charges a run that turns up after the verdict and leaves the verdict alone', async () => {
    const experiment = start(alone)
    const { trials, wait } = experiment
    trials.faultOf = (call) => (call === 'start' || call === 'find' ? 'lose-answer' : null)
    while (experiment.states().includes('planned') || experiment.verdicts().length === 0) {
      await wait(MINUTE)
      if (experiment.states().includes('omitted')) {
        cancelExperiment(records, experiment.key, cancelled, trials.now)
      }
    }
    const before = experiment.verdicts()
    expect(before[0].outcome).toBe('inconclusive')
    expect(experimentUsage(experiment.ledger())).toMatchObject({
      spentMicros: null,
      heldMicros: 1_000
    })
    trials.faultOf = () => null
    await experiment.finish()
    expect(experiment.verdicts()).toEqual(before)
    expect(experimentUsage(experiment.ledger())).toMatchObject({ spentMicros: 100, heldMicros: 0 })
  })
})

describe('a launch that is refused', () => {
  it('costs nothing when its trial was already left out', async () => {
    const experiment = start({ cases: fixtureCases(1), limits: limits(1, 1) })
    const { trials, schedule, wait } = experiment
    trials.faultOf = (call) => (call === 'start' || call === 'find' ? 'lose-request' : null)
    while (!experiment.states().includes('omitted')) {
      await wait(MINUTE)
    }
    expect(experimentUsage(experiment.ledger())?.heldMicros).toBe(1_000)
    trials.faultOf = () => null
    await experiment.finish()
    expect([...trials.runs.values()].map(({ trial }) => trial)).toEqual([schedule[1]])
    expect(experimentUsage(experiment.ledger())).toMatchObject({ spentMicros: 100, heldMicros: 0 })
  })

  const refuseTimes = ({ trials, schedule }: Experiment, times: number) => {
    let count = 0
    trials.refusalOf = ({ trial }) => {
      const isRefused = trial.operationId === schedule[0].operationId && count < times
      count += Number(isRefused)
      return isRefused ? decisionReason('workspace_missing') : null
    }
  }

  it('is tried again under a new ID and costs nothing', async () => {
    const experiment = start()
    refuseTimes(experiment, 1)
    await experiment.finish()
    expect(new Set(experiment.trials.starts).size).toBe(7)
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600, held: 0 })
  })

  it('leaves its pair out after three refusals', async () => {
    const experiment = start()
    const [first] = experiment.schedule
    refuseTimes(experiment, FOREVER)
    await experiment.finish()
    const own = experiment.sends().filter(({ subjectId }) => subjectId === first.operationId)
    expect(own).toHaveLength(3)
    expect(experiment.ledger().trials[first.operationId]).toMatchObject({
      state: 'omitted',
      reason: { code: 'launch_refused' }
    })
    expect(outcomeOf(experiment)).toMatchObject({ runs: 5, spent: 500, held: 0 })
    expect(experiment.verdicts()[0].coverage).toMatchObject({ completePairs: 2, omittedPairs: 1 })
  })

  it('does not count a launcher that is away as a refusal', async () => {
    const experiment = start()
    experiment.trials.isUnavailable = true
    for (let count = 0; count < 10; count += 1) {
      await experiment.wait(5 * MINUTE)
    }
    expect(experiment.sends().length).toBeGreaterThan(3)
    expect(experiment.states()).not.toContain('omitted')
    experiment.trials.isUnavailable = false
    await experiment.finish()
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600, held: 0 })
  })

  it('takes no refusal from a launcher that is away as proof about a lost request', async () => {
    const experiment = start({ cases: fixtureCases(1), limits: limits(1, 1) })
    const { trials } = experiment
    failOnce(experiment, 'start', 'hang-before')
    await untilDeadOrDone(experiment.advance())
    const request = trialSendSchema.parse(experiment.sends()[0].request)
    trials.isUnavailable = true
    await experiment.wait(MINUTE)
    expect(experiment.sends()).toMatchObject([{ status: 'unknown' }])
    trials.isUnavailable = false
    trials.deliver(request)
    await experiment.finish()
    expect(outcomeOf(experiment)).toMatchObject({ runs: 2, spent: 200 })
    expectSound(experiment)
  })
})

describe('a clock that is set back', () => {
  it('does not hold everything up until the old time returns', async () => {
    const experiment = start()
    const { trials } = experiment
    trials.now += 5 * HOUR
    trials.isScorerReady = false
    await experiment.advance()
    await experiment.wait()
    trials.isScorerReady = true
    trials.now -= 5 * HOUR
    for (const run of trials.runs.values()) {
      run.startedAt -= 5 * HOUR
      run.endsAt -= 5 * HOUR
    }
    const setBackTo = trials.now
    await experiment.finish()
    expect(trials.now - setBackTo).toBeLessThan(HOUR)
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600 })
  })

  it('waits a day for a cost, and not until the old time returns', async () => {
    const experiment = start({ cases: fixtureCases(1) })
    const { trials } = experiment
    trials.scriptOf = () => ({ costMicros: null })
    trials.now += FOREVER
    await experiment.advance()
    await experiment.wait()
    trials.now -= FOREVER
    const setBackTo = trials.now
    await experiment.finish(HOUR)
    expect(trials.now - setBackTo).toBeLessThan(26 * HOUR)
    expect(outcomeOf(experiment)).toMatchObject({ runs: 2, spent: null, held: 2_000 })
  })

  it('takes no late "unavailable" as proof once the request was sent again', async () => {
    const experiment = start({ cases: fixtureCases(1), limits: limits(1, 1) })
    const { trials } = experiment
    const send = trials.start.bind(trials)
    let answerFirst = (_reply: LaunchReply) => {}
    trials.start = () => {
      trials.start = () => Promise.reject(new Error('answer_lost'))
      return new Promise((resolve) => (answerFirst = resolve))
    }
    const slowStep = experiment.advance()
    await experiment.wait(MINUTE)
    trials.now -= 2 * MINUTE
    answerFirst({
      status: 'not-started',
      reason: decisionReason('launcher_unavailable'),
      isUnavailable: true
    })
    await slowStep
    trials.start = send
    trials.deliver(trialSendSchema.parse(experiment.sends()[0].request))
    await experiment.finish()
    expect(outcomeOf(experiment)).toMatchObject({ runs: 2, spent: 200 })
    expectSound(experiment)
  })
})

describe('stopping', () => {
  it('stops the running trial once, never starts the waiting one, and closes after the end', async () => {
    const experiment = start({ cases: fixtureCases(1), limits: limits(1, 1) })
    const { trials, key, wait, sends } = experiment
    trials.scriptOf = () => ({ durationMs: FOREVER, costMicros: 300 })
    trials.ignoresStops = true
    await experiment.advance()
    expect(cancelExperiment(records, key, cancelled, trials.now)).toEqual({ ok: true })
    expect(cancelExperiment(records, key, cancelled, trials.now)).toEqual({
      ok: true,
      replayed: true
    })
    expect(await wait()).toBe('waiting')
    expect(sends()).toMatchObject([{ status: 'stopping' }])
    expect(experiment.verdicts()).toEqual([])

    trials.ignoresStops = false
    await experiment.finish()
    expect(trials.working()).toEqual([])
    expect(new Set(trials.stops)).toEqual(new Set([sends()[0].operationId]))
    expect(outcomeOf(experiment)).toMatchObject({ runs: 1, spent: 300, held: 0 })
    expect(experiment.states().toSorted()).toEqual(['cancelled', 'omitted'])
    expect(experiment.codes()).toContain('experiment_cancelled')
  })

  it.each([
    ['time_limit', { durationMs: FOREVER, costMicros: 1_500 }, POLL_MS],
    ['cost_limit', { durationMs: 9_000, costMicros: 1_500 }, 5_000]
  ] as const)('stops a trial at its %s and charges what it spent', async (limit, script, poll) => {
    const experiment = start()
    const { trials, schedule, ledger } = experiment
    const [runaway] = schedule
    trials.scriptOf = ({ operationId }) => (operationId === runaway.operationId ? script : {})
    await experiment.advance()
    // the first look is due after 15 s, so only a run that began late is still within its time
    const [run] = trials.runs.values()
    run.startedAt += POLL_MS - poll
    run.endsAt += POLL_MS - poll
    await experiment.finish()
    expect(trials.stops).toEqual([`evaluations:${runaway.operationId}:a1`])
    expect(ledger().trials[runaway.operationId].result).toMatchObject({
      status: 'timeout',
      failureReason: limit
    })
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 2_000, held: 0 })
  })

  it('still charges a stopped trial when the first look at its final cost is lost', async () => {
    const experiment = start()
    const { trials, schedule } = experiment
    const [runaway] = schedule
    trials.scriptOf = ({ operationId }) =>
      operationId === runaway.operationId ? { durationMs: FOREVER, costMicros: 300 } : {}
    trials.faultOf = (call) => {
      if (call !== 'observe' || trials.stops.length === 0) {
        return null
      }
      trials.faultOf = () => null
      return 'lose-answer'
    }
    await experiment.finish()
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 800, held: 0 })
  })

  it('does not count time that passed after the launcher answered', async () => {
    const planned = fixturePlan().limits
    const experiment = start({
      trialTimeoutMs: MINUTE,
      limits: { ...planned, perTrial: { ...planned.perTrial, activeMs: MINUTE } }
    })
    const { trials } = experiment
    trials.scriptOf = () => ({ durationMs: 2 * POLL_MS })
    const observe = trials.observe.bind(trials)
    trials.observe = async (reference) => {
      const progress = await observe(reference)
      if (progress.status === 'running') {
        // the computer slept before the answer was handled
        trials.now += HOUR
      }
      return progress
    }
    await experiment.finish()
    expect(trials.stops).toEqual([])
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600 })
    expect(experiment.verdicts()[0].coverage).toMatchObject({ completePairs: 3 })
  })

  it('takes a charge in another currency as unknown', async () => {
    const experiment = start({ cases: fixtureCases(1) })
    const { trials } = experiment
    trials.scriptOf = ({ armId }) => (armId === 'candidate' ? { currency: 'EUR' } : {})
    await experiment.finish(HOUR)
    expect(outcomeOf(experiment)).toMatchObject({ runs: 2, spent: 100, held: 1_000 })
    expect(experiment.codes()).toContain('cost_unknown')
  })

  it('leaves out a trial whose end nobody can confirm, and keeps its slot taken', async () => {
    const experiment = start({ cases: fixtureCases(2), limits: limits(1, 1) })
    const { trials, schedule, wait } = experiment
    trials.scriptOf = () => ({ durationMs: FOREVER, costMicros: 300 })
    trials.ignoresStops = true
    await experiment.advance()
    for (let count = 0; count < 20; count += 1) {
      await wait(MINUTE)
    }
    expect(experiment.ledger().trials[schedule[0].operationId]).toMatchObject({
      state: 'omitted',
      reason: { code: 'trial_end_unknown' }
    })
    expect(trials.runs.size).toBe(1)
    expect(experimentUsage(experiment.ledger())).toMatchObject({
      spentMicros: 300,
      heldMicros: 700
    })
  })
})

describe('usage that comes after the end', () => {
  it('is charged once, and frees the money that the next pairs waited for', async () => {
    const planned = limits(2, 1)
    const experiment = start({
      limits: { ...planned, experiment: { ...planned.experiment, costMicros: 3_500 } }
    })
    const { trials, wait } = experiment
    const knownAt = trials.now + HOUR
    trials.scriptOf = () => ({ costMicros: trials.now < knownAt ? null : 100 })
    await experiment.advance()
    await wait()
    expect(experiment.states().filter((state) => state === 'recorded')).toHaveLength(2)
    expect(experimentUsage(experiment.ledger())).toMatchObject({
      spentMicros: null,
      heldMicros: 2_000
    })
    await experiment.finish(MINUTE)
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600, held: 0 })
    expect(experiment.codes()).not.toContain('cost_unknown')
    expectSound(experiment)
  })

  it('holds up no verdict once the deadline lets nothing else start', async () => {
    const planned = limits(2, 1)
    const experiment = start({
      limits: {
        ...planned,
        experiment: { ...planned.experiment, costMicros: 3_500 },
        deadlineAt: 1_000_000 + HOUR
      }
    })
    const { trials, wait } = experiment
    trials.scriptOf = () => ({
      costMicros: null,
      result: { status: 'failed', failureReason: 'crashed' }
    })
    await experiment.advance()
    await wait()
    expect(experiment.verdicts()).toEqual([])
    await wait(HOUR)
    expect(experiment.verdicts()).toMatchObject([{ coverage: { completePairs: 1 } }])
    expect(experiment.ledger().phase).toBe('exhausted')
  })

  it('is asked about only after the running trials', async () => {
    const experiment = start()
    const { trials, key } = experiment
    trials.scriptOf = () => ({ costMicros: null })
    await experiment.advance()
    await experiment.wait()
    const observe = trials.observe.bind(trials)
    const asked: string[] = []
    trials.observe = (reference) => {
      asked.push(reference)
      trials.now += MINUTE
      return observe(reference)
    }
    trials.now += POLL_MS
    await advanceExperiment(records, { launcher: trials, scorer: trials, evaluator }, key, {
      now: () => trials.now,
      deadline: trials.now + 1
    })
    // the first pair has ended without a cost, and its rows have waited longer
    expect(asked).toEqual(['run-3'])
  })

  it('does not delay a verdict that it cannot change', async () => {
    const experiment = start({ cases: fixtureCases(1) })
    const { trials, wait } = experiment
    const knownAt = trials.now + HOUR
    trials.scriptOf = ({ armId }) =>
      armId === 'candidate'
        ? { durationMs: FOREVER, costMicros: trials.now < knownAt ? null : 300 }
        : {}
    await experiment.advance()
    expect(await wait()).toBe('waiting')
    const before = experiment.verdicts()
    expect(before).toMatchObject([{ coverage: { completePairs: 1 } }])
    expect(experiment.codes()).toContain('cost_unknown')
    await experiment.finish(MINUTE)
    expect(outcomeOf(experiment)).toMatchObject({ runs: 2, spent: 400, held: 0 })
    expect(experiment.verdicts()).toEqual(before)
  })
})

describe('scoring', () => {
  it('waits for a late score without another run', async () => {
    const experiment = start()
    experiment.trials.isScorerReady = false
    for (let count = 0; count < 30; count += 1) {
      await experiment.wait(10 * MINUTE)
    }
    // the worker has ended, so only the score is missing and other trials may run
    expect(new Set(experiment.states())).toEqual(new Set(['dispatched']))
    experiment.trials.isScorerReady = true
    await experiment.finish()
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600 })
    expect(new Set(experiment.states())).toEqual(new Set(['recorded']))
  })

  it('asks once while another step waits for the answer', async () => {
    const experiment = start()
    const { trials, advance } = experiment
    const asked: string[] = []
    const score = trials.score.bind(trials)
    trials.score = async (trial) => {
      asked.push(trial.operationId)
      await advance()
      return score(trial)
    }
    await experiment.finish()
    expect(asked.toSorted()).toEqual(
      experiment.schedule.map(({ operationId }) => operationId).toSorted()
    )
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600 })
  })

  it('leaves a trial out when no score comes within a day', async () => {
    const experiment = start()
    const { trials, schedule, ledger } = experiment
    const [first] = schedule
    // a result for another trial is no score either
    trials.scriptOf = ({ operationId }) =>
      operationId === first.operationId ? { result: { operationId: schedule[1].operationId } } : {}
    await experiment.finish(HOUR)
    expect(trials.now).toBeGreaterThan(1_000_000 + 24 * HOUR)
    expect(ledger().trials[first.operationId]).toMatchObject({
      state: 'omitted',
      reason: { code: 'score_missing' }
    })
    expect(outcomeOf(experiment)).toMatchObject({ runs: 6, spent: 600 })
    expect(experiment.verdicts()[0].coverage).toMatchObject({ completePairs: 2, omittedPairs: 1 })
  })
})

describe('verdicts', () => {
  const minimumEvidence = { units: 20, unitsByKind: {}, maximumOmittedShare: 0.05 }
  const isCandidate = ({ armId }: PlannedTrial) => armId === 'candidate'
  const quality = { ...correctRepair, tolerance: 0.3 }
  const metric = (change: Partial<PlannedMetric>): PlannedMetric => ({
    definition: quality,
    role: 'primary',
    caseKinds: null,
    failureValue: 0,
    ...change
  })
  const cost = { definition: trialCost, failureValue: null }
  const wide = (count: number, change: Partial<ExperimentPlan> = {}) =>
    start({
      cases: fixtureCases(count),
      metrics: [metric({}), metric({ ...cost, role: 'observed' })],
      minimumEvidence,
      limits: limits(8, 4),
      ...change
    })
  const savings = [metric(cost), metric({ role: 'guardrail' })]
  const cheaper = (trial: PlannedTrial) => (isCandidate(trial) ? 100 : 500)

  it('supports an improvement, and says that it was simulated', async () => {
    const experiment = wide(20)
    experiment.trials.scriptOf = (trial) => ({ result: scored(isCandidate(trial) ? 1 : 0) })
    await experiment.finish()
    expect(experiment.verdicts()).toMatchObject([{ outcome: 'eligible', nature: 'simulated' }])
    expect(experiment.codes()).toContain('simulated_evidence')
  })

  it.each([
    ['is stopped', FOREVER, 0],
    ['ended before anyone looked', POLL_MS - 1, 0],
    ['ended a while before its time was reported', POLL_MS - 1, HOUR]
  ])('counts an overrun as a loss when the trial %s', async (_, durationMs, reportedAfter) => {
    const experiment = wide(20)
    const { trials } = experiment
    const knownAt = trials.now + reportedAfter
    trials.scriptOf = (trial) =>
      isCandidate(trial) ? { durationMs, isTimeKnown: trials.now >= knownAt } : {}
    await experiment.finish()
    expect(experiment.verdicts()).toMatchObject([
      { outcome: 'rejected', coverage: { completePairs: 20 } }
    ])
    expect(experiment.codes()).toContain('metric_worse')
  })

  it.each([
    ['reported at once', 0],
    ['reported an hour later', HOUR]
  ])('counts a cost over the limit as a loss when it is %s', async (_, reportedAfter) => {
    const experiment = wide(20)
    const { trials } = experiment
    const knownAt = trials.now + reportedAfter
    trials.scriptOf = (trial) =>
      isCandidate(trial) ? { costMicros: trials.now >= knownAt ? 1_500 : null } : {}
    await experiment.finish()
    expect(experiment.verdicts()).toMatchObject([
      { outcome: 'rejected', coverage: { completePairs: 20 } }
    ])
    expect(experiment.codes()).toContain('metric_worse')
  })

  it('waits for no cost once the launcher says none will come', async () => {
    const experiment = wide(20)
    const { trials } = experiment
    trials.scriptOf = () => ({ costMicros: null, isUsageFinal: true })
    const openedAt = trials.now
    await experiment.finish()
    expect(experiment.verdicts()).toHaveLength(1)
    expect(trials.now - openedAt).toBeLessThan(HOUR)
    expect(outcomeOf(experiment)).toMatchObject({ spent: null, held: 40_000 })
  })

  it('keeps that word when every later look is lost', async () => {
    const experiment = wide(1)
    const { trials, wait } = experiment
    trials.scriptOf = () => ({ costMicros: null, isUsageFinal: true })
    trials.isScorerReady = false
    for (let step = 0; step < 8; step += 1) {
      await wait()
    }
    trials.faultOf = (call) => (call === 'observe' ? 'lose-request' : null)
    trials.isScorerReady = true
    const scoredAt = trials.now
    await experiment.finish()
    expect(trials.now - scoredAt).toBeLessThan(HOUR)
  })

  it('waits for the exact cost behind an estimate, also after a lost look', async () => {
    const experiment = wide(20)
    const { trials, wait } = experiment
    let exact = false
    trials.scriptOf = (trial) => ({
      ...(isCandidate(trial) ? { costMicros: exact ? 1_500 : 900, isCostEstimated: !exact } : {}),
      result: scored(isCandidate(trial) ? 1 : 0)
    })
    for (let step = 0; step < 60; step += 1) {
      await wait()
    }
    trials.faultOf = (call) => (call === 'observe' ? 'lose-request' : null)
    await wait(MINUTE)
    expect(experiment.verdicts()).toEqual([])
    trials.faultOf = () => null
    exact = true
    await experiment.finish()
    expect(experiment.verdicts()).toMatchObject([{ outcome: 'rejected' }])
  })

  it.each([14_500, 15_500])('passes a trial of %i ms that costs its whole limit', async (ms) => {
    const planned = limits(8, 4)
    const experiment = wide(20, {
      trialTimeoutMs: MINUTE,
      limits: {
        ...planned,
        experiment: { ...planned.experiment, activeMs: HOUR },
        perArm: { ...planned.perArm, activeMs: HOUR },
        perTrial: { ...planned.perTrial, activeMs: MINUTE }
      }
    })
    experiment.trials.scriptOf = (trial) => ({
      durationMs: ms,
      costMicros: 1_000,
      result: scored(isCandidate(trial) ? 1 : 0)
    })
    await experiment.finish()
    expect(experiment.trials.stops).toEqual([])
    expect(experiment.verdicts()).toMatchObject([{ outcome: 'eligible' }])
  })

  it.each([
    ['time', { isTimeKnown: false }],
    ['cost', { costMicros: null }],
    ['cost in this currency', { currency: 'EUR', costMicros: 1_500 }]
  ])('takes a trial whose %s stays unknown as neither a loss nor a pass', async (_, unknown) => {
    const experiment = wide(20)
    experiment.trials.scriptOf = (trial) => (isCandidate(trial) ? unknown : {})
    await experiment.finish(HOUR)
    expect(experiment.verdicts()).toMatchObject([
      { outcome: 'inconclusive', coverage: { completePairs: 0, omittedPairs: 20 } }
    ])
    expect(experiment.codes()).not.toContain('metric_worse')
  })

  it('rejects a cheaper candidate that does worse', async () => {
    const experiment = wide(20, { metrics: savings })
    experiment.trials.scriptOf = (trial) => ({
      costMicros: cheaper(trial),
      result: scored(isCandidate(trial) ? 0 : 1)
    })
    await experiment.finish()
    expect(experiment.verdicts()).toMatchObject([{ outcome: 'rejected' }])
  })

  it('finds no improvement in many equal pairs and decides nothing from a few', async () => {
    const many = wide(20)
    await many.finish()
    expect(many.verdicts()).toMatchObject([{ outcome: 'rejected' }])
    expect(many.codes()).toContain('no_improvement')
    const few = wide(6)
    await few.finish()
    expect(few.verdicts()).toMatchObject([{ outcome: 'inconclusive' }])
    expect(few.codes()).toContain('too_few_units')
  })

  it('claims a saving only when every cost is known, and waits a day for a late one', async () => {
    const outcomeWith = async (reportedAfter: number) => {
      const experiment = wide(20, { metrics: savings })
      const { trials } = experiment
      const knownAt = trials.now + reportedAfter
      trials.scriptOf = (trial) => ({
        costMicros:
          isCandidate(trial) && trial.caseId === 'defect-3' && trials.now < knownAt
            ? null
            : cheaper(trial)
      })
      await experiment.finish(30 * MINUTE)
      expect(trials.now - knownAt).toBeLessThan(HOUR)
      return experiment
    }
    const late = await outcomeWith(20 * HOUR)
    expect(late.verdicts()).toMatchObject([{ outcome: 'eligible' }])
    const unknown = await outcomeWith(48 * HOUR)
    expect(unknown.verdicts()).toMatchObject([{ outcome: 'inconclusive' }])
    expect(unknown.codes()).toContain('cost_unknown')
    expect(experimentUsage(unknown.ledger())).toMatchObject({
      spentMicros: 19 * 100 + 20 * 500,
      heldMicros: 1_000,
      quality: 'partial'
    })
  })
})

describe('opening', () => {
  it('makes two experiments from the same content, which share no operation ID', async () => {
    const first = start()
    const second = start()
    await first.finish()
    await second.finish()
    expect(new Set([...first.trials.starts, ...second.trials.starts]).size).toBe(12)
  })

  it('opens one experiment for each operation ID and project', () => {
    const request = { operationId: 'open-again' }
    const first = open({}, request)
    expect(first).toMatchObject({ ok: true })
    expect(open({}, request)).toEqual(first)
    expect(open({ seed: 'seed-2' }, request)).toEqual({
      ok: false,
      reasons: [decisionReason('operation_conflict', 'open-again')]
    })
    expect(records.openStates(PROJECT, 'experiment')).toHaveLength(1)
    const elsewhere = open({}, { ...request, projectKey: 'folder:/other' })
    expect(elsewhere).toMatchObject({ ok: true, key: { projectKey: 'folder:/other' } })
    expect(elsewhere).not.toMatchObject({ digest: first.ok ? first.digest : null })
  })

  it('opens a plan with enforced bounds only for a launcher that enforces them', () => {
    const careless = { enforcesLimits: false }
    expect(open({}, careless)).toEqual({
      ok: false,
      reasons: [decisionReason('bounds_not_enforced', 'enforced')]
    })
    const estimated = { ...fixturePlan().limits, strict: [], bounds: 'estimate' as const }
    expect(open({ limits: estimated }, careless)).toMatchObject({ ok: true })
  })

  it('sends every trial with the limits it has to keep', async () => {
    const experiment = start()
    await experiment.finish()
    const sent = experiment.sends().map(({ request }) => trialSendSchema.parse(request).limits)
    expect(sent).toEqual(
      Array.from({ length: 6 }, () => ({
        currency: 'USD',
        costMicros: 1_000,
        activeMs: 10_000,
        trialTimeoutMs: 10_000,
        maximumRepairs: 3
      }))
    )
  })

  it('refuses a measured plan when the launcher only simulates', () => {
    expect(open({ nature: 'measured' })).toEqual({
      ok: false,
      reasons: [decisionReason('nature_mismatch', 'measured')]
    })
    expect(records.openStates(PROJECT, 'experiment')).toEqual([])
  })
})
