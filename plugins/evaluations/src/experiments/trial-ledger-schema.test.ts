import { expect, it } from 'vitest'
import { decisionReason } from '../evidence/evidence-records'
import { applyOrThrow, fixtureResult, freezeFixture, sendTrial } from './experiment-fixtures'
import { openTrialLedger } from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'
import { buildTrialSchedule } from './trial-schedule'

/** One trial with unknown cost, one omitted, one running, the rest waiting. */
function interruptedExperiment() {
  const frozen = freezeFixture()
  const [first, second, third] = buildTrialSchedule(frozen)
  let ledger = sendTrial(frozen, openTrialLedger(frozen), first)
  ledger = applyOrThrow(frozen, ledger, {
    type: 'usage',
    operationId: first.operationId,
    cumulativeMicros: null,
    quality: 'unavailable',
    final: true,
    activeMs: null,
    now: 2
  })
  ledger = applyOrThrow(frozen, ledger, {
    type: 'record',
    result: fixtureResult(frozen, first),
    now: 3
  })
  ledger = applyOrThrow(frozen, sendTrial(frozen, ledger, second), {
    type: 'omit',
    operationId: second.operationId,
    reason: decisionReason('launch_unknown', second.operationId),
    now: 4
  })
  return { first, ledger: sendTrial(frozen, ledger, third) }
}

const stored = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

it('reads back exactly the ledger that was stored', () => {
  const { ledger } = interruptedExperiment()
  expect(trialLedgerSchema.parse(stored(ledger))).toStrictEqual(ledger)
})

it('refuses a ledger it could misread', () => {
  const { first, ledger } = interruptedExperiment()
  const { operationId } = first
  const withEntry = (change: object) => ({
    ...ledger,
    trials: { ...ledger.trials, [operationId]: { ...ledger.trials[operationId], ...change } }
  })
  const isReadable = (value: unknown) => trialLedgerSchema.safeParse(stored(value)).success

  expect(isReadable(ledger)).toBe(true)
  expect(isReadable({ ...ledger, version: 2 })).toBe(false)
  expect(isReadable({ ...ledger, budget: { ...ledger.budget, version: 2 } })).toBe(false)
  expect(isReadable({ ...ledger, addedLater: null })).toBe(false)
  expect(isReadable(withEntry({ state: 'uncertain' }))).toBe(false)
  // without its result or reason, an ended trial would count as pending
  expect(isReadable(withEntry({ result: null }))).toBe(false)
  expect(isReadable(withEntry({ state: 'omitted', result: null }))).toBe(false)
})
