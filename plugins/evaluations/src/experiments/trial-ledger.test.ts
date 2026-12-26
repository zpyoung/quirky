import { describe, expect, it } from 'vitest'
import { decisionReason } from '../evidence/evidence-records'
import {
  applyOrThrow,
  fixtureCases,
  fixturePlan,
  fixtureResult,
  freezeFixture,
  runFixture,
  sendTrial
} from './experiment-fixtures'
import type { ExperimentPlan, FrozenPlan } from './experiment-plan'
import { nextTrials } from './pair-admission'
import {
  experimentUsage,
  foldTrialLedger,
  openTrialLedger,
  outstandingTrials,
  trialEvidence,
  type TrialEvent,
  type TrialLedger
} from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

const limits = (change: Partial<ExperimentPlan['limits']>) => ({
  ...fixturePlan().limits,
  ...change
})
const group = (costMicros: number, concurrency = 1) => ({
  costMicros,
  activeMs: 10_000_000,
  concurrency
})
const refusal = (frozen: FrozenPlan, ledger: TrialLedger, event: TrialEvent) => {
  const { outcome } = foldTrialLedger(frozen, ledger, event)
  return outcome.ok ? null : outcome.reasons.map(({ code }) => code).join(' ')
}
const spend = (
  { operationId }: PlannedTrial,
  cumulativeMicros: number | null,
  change: Partial<Extract<TrialEvent, { type: 'usage' }>> = {}
): TrialEvent => ({
  type: 'usage',
  operationId,
  cumulativeMicros,
  quality: cumulativeMicros === null ? 'unavailable' : 'reported',
  final: true,
  activeMs: cumulativeMicros === null ? null : 10,
  now: 2,
  ...change
})
const finish = (frozen: FrozenPlan, ledger: TrialLedger, trial: PlannedTrial): TrialLedger =>
  applyOrThrow(frozen, applyOrThrow(frozen, ledger, spend(trial, 100)), {
    type: 'record',
    result: fixtureResult(frozen, trial),
    now: 3
  })

it('sends a trial again only on proof that nothing ran', () => {
  const frozen = freezeFixture()
  const [trial] = buildTrialSchedule(frozen)
  const { operationId } = trial
  const sent = sendTrial(frozen, openTrialLedger(frozen), trial)
  const notSent: TrialEvent = { type: 'not-sent', operationId, now: 3 }
  expect(refusal(frozen, sent, { type: 'dispatch', operationId, now: 3 })).toBe(
    'already_dispatched'
  )
  const returned = applyOrThrow(frozen, sent, notSent)
  expect(returned.trials[operationId]).toMatchObject({ state: 'planned', attempt: 2 })
  expect(experimentUsage(returned)).toMatchObject({ spentMicros: null, heldMicros: 0 })

  // a final reading means that the worker ran, even when it measured nothing
  const ended = applyOrThrow(frozen, sent, spend(trial, null))
  expect(refusal(frozen, ended, notSent)).toBe('trial_already_ended')

  const charged = applyOrThrow(frozen, sent, spend(trial, 5, { final: false }))
  expect(refusal(frozen, charged, notSent)).toBe('trial_was_charged')
})

describe('budget', () => {
  it('opens no pair it cannot pay for in full, and says when it has to stop', () => {
    const frozen = freezeFixture({
      cases: fixtureCases(5),
      limits: limits({ experiment: group(3_500), perArm: group(3_500) })
    })
    const ledger = runFixture(
      frozen,
      () => ({}),
      () => 1_000
    )
    const states = Object.values(ledger.trials).map(({ state }) => state)
    // 1,500 would pay for one more trial, but not for a pair
    expect(ledger.phase).toBe('exhausted')
    expect(states.filter((state) => state === 'recorded')).toHaveLength(2)
    expect(states.filter((state) => state === 'cancelled')).toHaveLength(8)
    expect(experimentUsage(ledger)?.spentMicros).toBe(2_000)
  })

  it('holds the full bound of a trial whose cost nobody measured', () => {
    const frozen = freezeFixture({
      limits: limits({ experiment: group(3_900), perArm: group(3_900) })
    })
    const [first, second] = buildTrialSchedule(frozen)
    const sent = sendTrial(frozen, openTrialLedger(frozen), first)
    const unmeasured = applyOrThrow(frozen, applyOrThrow(frozen, sent, spend(first, null)), {
      type: 'record',
      result: fixtureResult(frozen, first),
      now: 3
    })
    const afterPair = (firstCost: TrialLedger) =>
      finish(frozen, sendTrial(frozen, firstCost, second), second)
    expect(nextTrials(frozen, afterPair(unmeasured), 4)).toHaveLength(1)
    const tight = freezeFixture({
      limits: limits({ experiment: group(2_900), perArm: group(2_900) })
    })
    const [one, two] = buildTrialSchedule(tight)
    const open = applyOrThrow(
      tight,
      applyOrThrow(tight, sendTrial(tight, openTrialLedger(tight), one), spend(one, null)),
      { type: 'record', result: fixtureResult(tight, one), now: 3 }
    )
    const ended = finish(tight, sendTrial(tight, open, two), two)
    expect(experimentUsage(ended)).toMatchObject({ spentMicros: 100, heldMicros: 1_000 })
    expect(ended.phase).toBe('exhausted')
  })

  it('keeps one charge for a trial measured twice after its stored ledger is read back, and pays for its pair', () => {
    const frozen = freezeFixture({
      limits: limits({ experiment: group(2_900), perArm: group(2_900) })
    })
    const [first, second] = buildTrialSchedule(frozen)
    const sent = sendTrial(frozen, openTrialLedger(frozen), first)
    const measured = applyOrThrow(frozen, sent, spend(first, 100, { final: false }))

    // resumed as experiment-run does: only the stored state, parsed by its schema
    const restored = trialLedgerSchema.parse(JSON.parse(JSON.stringify(measured)))
    expect(restored).toStrictEqual(measured)
    const duplicate = foldTrialLedger(frozen, restored, spend(first, 100, { final: false }))
    expect(duplicate.outcome).toMatchObject({ ok: true })
    expect(experimentUsage(duplicate.ledger)).toMatchObject({ spentMicros: 100 })

    const recorded = applyOrThrow(
      frozen,
      applyOrThrow(frozen, duplicate.ledger, spend(first, 100)),
      { type: 'record', result: fixtureResult(frozen, first), now: 3 }
    )
    const finished = finish(frozen, sendTrial(frozen, recorded, second), second)
    expect(experimentUsage(finished)).toMatchObject({ spentMicros: 200, heldMicros: 0 })
  })

  it('refuses a trial whose pair is not open yet', () => {
    const frozen = freezeFixture({ limits: limits({ experiment: group(1_000_000, 1) }) })
    const schedule = buildTrialSchedule(frozen)
    const sent = sendTrial(frozen, openTrialLedger(frozen), schedule[0])
    const later: TrialEvent = { type: 'reserve', operationId: schedule[4].operationId, now: 1 }
    expect(refusal(frozen, sent, later)).toBe('concurrency_limit')
    expect(refusal(frozen, openTrialLedger(frozen), later)).toBe('pair_not_open')
  })

  it('puts a trial back in line when its dispatch is refused', () => {
    const frozen = freezeFixture({ limits: limits({ deadlineAt: 20_000 }) })
    const [{ operationId }] = buildTrialSchedule(frozen)
    const reserved = applyOrThrow(frozen, openTrialLedger(frozen), {
      type: 'reserve',
      operationId,
      now: 1
    })
    const late = foldTrialLedger(frozen, reserved, { type: 'dispatch', operationId, now: 20_000 })
    expect(late.outcome).toMatchObject({ ok: false, reasons: [{ code: 'deadline_passed' }] })
    expect(late.ledger.phase).toBe('exhausted')
    expect(experimentUsage(late.ledger)).toMatchObject({ spentMicros: null, heldMicros: 0 })
  })

  it('opens no pair that cannot end before the deadline', () => {
    const frozen = freezeFixture({ limits: limits({ deadlineAt: 20_000 }) })
    const idle = openTrialLedger(frozen)
    expect(nextTrials(frozen, idle, 10_000)).not.toHaveLength(0)
    expect(nextTrials(frozen, idle, 10_001)).toEqual([])
    expect(applyOrThrow(frozen, idle, { type: 'advance', now: 10_001 }).phase).toBe('exhausted')

    const oneByOne = freezeFixture({
      limits: limits({ experiment: group(1_000_000), deadlineAt: 20_000 })
    })
    expect(nextTrials(oneByOne, openTrialLedger(oneByOne), 0)).toHaveLength(1)
    expect(nextTrials(oneByOne, openTrialLedger(oneByOne), 1)).toEqual([])
  })

  it('pays for an independent check from the reserve, once the worker freed its slot', () => {
    const frozen = freezeFixture({
      cases: fixtureCases(1),
      limits: limits({
        experiment: group(2_500, 1),
        finalReserve: { costMicros: 500, activeMs: 0 }
      })
    })
    const [trial] = buildTrialSchedule(frozen)
    const check: TrialEvent = {
      type: 'reserve-check',
      checkId: 'review-1',
      operationId: trial.operationId,
      bound: { costMicros: 500, activeMs: 10 },
      now: 3
    }
    const sent = sendTrial(frozen, openTrialLedger(frozen), trial)
    expect(refusal(frozen, sent, check)).toBe('concurrency_limit')
    const checking = applyOrThrow(frozen, applyOrThrow(frozen, sent, spend(trial, 100)), check)
    expect(refusal(frozen, checking, check)).toBe('check_already_started')
    const settled = applyOrThrow(frozen, checking, {
      type: 'settle-check',
      checkId: 'review-1',
      cumulativeMicros: 40,
      quality: 'reported',
      activeMs: 5,
      now: 4
    })
    expect(experimentUsage(settled)?.spentMicros).toBe(140)
  })
})

describe('results', () => {
  it('accepts one result per trial and replays an equal one', () => {
    const frozen = freezeFixture()
    const [trial, partner] = buildTrialSchedule(frozen)
    const record = (value: number): TrialEvent => ({
      type: 'record',
      result: fixtureResult(frozen, trial, { repairs: value }),
      now: 3
    })
    expect(refusal(frozen, openTrialLedger(frozen), record(0))).toBe('trial_not_dispatched')
    const recorded = applyOrThrow(
      frozen,
      sendTrial(frozen, openTrialLedger(frozen), trial),
      record(0)
    )
    expect(foldTrialLedger(frozen, recorded, record(0)).outcome).toEqual({
      ok: true,
      replayed: true
    })
    const conflict = foldTrialLedger(frozen, recorded, record(1))
    expect(conflict.outcome).toMatchObject({ reasons: [{ code: 'result_conflict' }] })
    expect(conflict.ledger).toBe(recorded)
    expect(
      refusal(freezeFixture({ seed: 'other' }), recorded, {
        type: 'reserve',
        operationId: partner.operationId,
        now: 1
      })
    ).toBe('plan_mismatch')
  })

  it('refuses to use a result from the wrong start, a shared session or a worker claim', () => {
    const frozen = freezeFixture()
    const [trial] = buildTrialSchedule(frozen)
    const [evidence] = fixtureResult(frozen, trial).evidence
    const problems = (change: Partial<ReturnType<typeof fixtureResult>>) => {
      const ledger = applyOrThrow(frozen, sendTrial(frozen, openTrialLedger(frozen), trial), {
        type: 'record',
        result: fixtureResult(frozen, trial, change),
        now: 2
      })
      return trialEvidence(frozen, ledger)[0].reasons.map(({ code }) => code)
    }
    expect(problems({})).toEqual([])
    expect(problems({ inputDigest: frozen.digest, isolatedSession: false })).toEqual([
      'input_mismatch',
      'session_shared'
    ])
    expect(problems({ handoffDigest: frozen.digest })).toEqual(['handoff_mismatch'])
    expect(problems({ evidence: [{ ...evidence, origin: 'worker-claim' }] })).toEqual([
      'evidence_is_worker_claim'
    ])
    expect(problems({ evidence: [{ ...evidence, partition: null }] })).toEqual([
      'evidence_partition_mismatch'
    ])
    expect(problems({ evidence: [] })).toEqual(['evidence_missing'])
    expect(problems({ evidence: [{ ...evidence, quality: 'partial' }] })).toEqual([
      'evidence_missing'
    ])
    expect(problems({ measurements: { cost: { value: -1, quality: 'reported' } } })).toEqual([
      'value_outside_range'
    ])
    expect(
      problems({ measurements: { 'verified-correct': { value: 2, quality: 'reported' } } })
    ).toEqual(['value_outside_range'])
  })
})

describe('stopping', () => {
  const reason = decisionReason('user_cancelled')

  it('cancels everything unsent and leaves running work to be stopped by ID', () => {
    const frozen = freezeFixture()
    const [first, second] = buildTrialSchedule(frozen)
    const sent = sendTrial(frozen, openTrialLedger(frozen), first)
    const reserved = applyOrThrow(frozen, sent, {
      type: 'reserve',
      operationId: second.operationId,
      now: 1
    })
    const cancelled = applyOrThrow(frozen, reserved, {
      type: 'cancel',
      operationId: null,
      reason,
      now: 2
    })
    expect(outstandingTrials(cancelled)).toEqual([first.operationId])
    expect(nextTrials(frozen, cancelled, 3)).toEqual([])
    expect(experimentUsage(cancelled)?.heldMicros).toBe(1_000)
    const omitted = applyOrThrow(frozen, applyOrThrow(frozen, cancelled, spend(first, 300)), {
      type: 'omit',
      operationId: first.operationId,
      reason,
      now: 3
    })
    expect(outstandingTrials(omitted)).toEqual([])
    expect(experimentUsage(omitted)).toMatchObject({ spentMicros: 300, heldMicros: 0 })
  })

  it('cancels one waiting trial, but never one that was sent', () => {
    const frozen = freezeFixture()
    const [first, second] = buildTrialSchedule(frozen)
    const sent = sendTrial(frozen, openTrialLedger(frozen), first)
    const cancel = ({ operationId }: PlannedTrial): TrialEvent => ({
      type: 'cancel',
      operationId,
      reason,
      now: 2
    })
    expect(refusal(frozen, sent, cancel(first))).toBe('trial_already_sent')
    expect(nextTrials(frozen, applyOrThrow(frozen, sent, cancel(second)), 2)).not.toContain(second)
  })

  it('stops an arm after its confirmed violations, and the experiment with its last rival', () => {
    const frozen = freezeFixture({ cases: fixtureCases(10), stopArmAfterViolations: 2 })
    const ledger = runFixture(frozen, ({ armId }) =>
      armId === 'candidate'
        ? { constraints: [{ id: 'permissions', status: 'failed', reason: 'shared_branch_write' }] }
        : {}
    )
    const recorded = buildTrialSchedule(frozen).filter(
      ({ operationId, armId }) =>
        armId === 'candidate' && ledger.trials[operationId].state === 'recorded'
    )
    expect(recorded).toHaveLength(2)
    expect(ledger.stoppedArms.candidate.evidenceIds).toHaveLength(2)
    expect(ledger.phase).toBe('complete')
  })
})
