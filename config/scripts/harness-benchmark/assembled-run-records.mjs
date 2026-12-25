import {
  RUN_RECORDS_CONTRACT,
  RUN_RECORDS_CONTRACT_VERSION,
  digestOf,
  recordDigestFor,
  recordIdFor
} from './run-records-v1.ts'

const BUDGET = { timeoutMs: 1000, maxCostMicros: '500000', maxFollowUps: 1 }
const RUN_ID = 'assembled'

export const TASKS = ['first', 'second'].map((taskId) => ({
  taskId,
  kind: 'bug-fix',
  revision: 'a'.repeat(40),
  snapshotDigest: digestOf(`snapshot ${taskId}`),
  taskDigest: digestOf(taskId),
  allowedTools: ['read'],
  budget: BUDGET,
  mayChange: ['src/'],
  expectedTests: { public: 1, acceptance: 2, regression: 2 },
  dataAccess: {
    workspace: 'read-write',
    outsideWorkspace: 'none',
    network: 'model-provider-only',
    secrets: 'harness-sign-in-only'
  }
}))

export const verdict = ({ acceptance = 2, regression = 2 } = {}) => ({
  verified: acceptance === 2 && regression === 2,
  acceptancePassed: acceptance,
  acceptanceExpected: 2,
  regressionPassed: regression,
  regressionExpected: 2,
  unexpectedChanges: 0,
  changedFiles: 1
})

const NOT_RUN = {
  reason: null,
  firstPass: null,
  final: null,
  interventions: { followUps: 0, humanRequests: 0 },
  modelsServed: [],
  usage: null,
  cost: { currency: null, micros: null, quality: 'unavailable' },
  observation: { startedAt: null, elapsedMs: null }
}

/** One finished attempt that cost one dollar and took a second. */
export const verified = (changes = {}) => ({
  ...NOT_RUN,
  status: 'completed',
  firstPass: verdict(),
  final: verdict(),
  modelsServed: ['model-a'],
  cost: { currency: 'USD', micros: '1000000', quality: 'reported' },
  observation: { startedAt: '2026-01-01T00:00:00.000Z', elapsedMs: 1000 },
  ...changes
})

/** Cut short, so only part of its cost is known. */
export const timedOut = verified({
  status: 'timed-out',
  reason: 'attempt-timeout',
  firstPass: null,
  final: null,
  cost: { currency: 'USD', micros: '500000', quality: 'partial' }
})

export const notRun = (status, reason) => ({ ...NOT_RUN, status, reason })

/** An arm and what happened to it: `outcomeOf(taskId)` is one of the outcomes above. */
export function assembleArm(armId, role, outcomeOf, changes = {}) {
  const configuration = {
    evidence: 'live',
    harness: armId,
    adapterVersion: 1,
    harnessVersion: '1.0.0',
    engineVersion: null,
    binarySha256: null,
    platform: 'darwin-arm64',
    extensionSet: [],
    model: 'provider/model-a',
    effort: 'high',
    tools: ['read'],
    settings: {},
    confinement: 'sandbox-exec',
    costAssumptions: {
      source: 'harness-reported',
      microsPerMillionInput: null,
      microsPerMillionCachedInput: null,
      microsPerMillionOutput: null
    },
    ...changes
  }
  return {
    exported: { armId, role, configurationDigest: digestOf(configuration), configuration },
    outcomeOf
  }
}

/** A consistent export of one repetition, for tests that need particular outcomes. */
export function assembleRunRecords(arms) {
  const value = {
    contract: RUN_RECORDS_CONTRACT,
    version: RUN_RECORDS_CONTRACT_VERSION,
    corpus: {
      corpusId: 'assembled-tasks',
      corpusVersion: 1,
      corpusDigest: digestOf(TASKS),
      tasks: TASKS
    },
    run: { runId: RUN_ID, seed: 1, repetitions: 1, live: true, maxCostMicros: '9000000' },
    arms: arms.map(({ exported }) => exported),
    records: arms.flatMap(({ exported: { armId, configurationDigest }, outcomeOf }) =>
      TASKS.map(({ taskId, snapshotDigest }) => {
        const identity = { configurationDigest, taskId, snapshotDigest, repetition: 1 }
        const record = {
          recordId: recordIdFor(RUN_ID, identity),
          armId,
          ...identity,
          effectiveBudget: BUDGET,
          ...outcomeOf(taskId)
        }
        return { ...record, recordDigest: recordDigestFor(record) }
      })
    )
  }
  // A JSON copy shares nothing, so a test can edit one record without changing the others.
  return JSON.parse(JSON.stringify(value))
}
