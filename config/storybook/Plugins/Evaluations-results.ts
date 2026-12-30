import { runDurationMs } from '../../../plugins/evaluations/src/overview/run-overview'
import {
  cost,
  emptyTotals,
  finishedMs,
  now,
  perSuccess,
  run,
  startedMs,
  totals
} from './Evaluations-samples'

export const rule = {
  windowDays: 14,
  requireChecks: true,
  requireReview: true,
  qualityBar: null,
  laborRate: null,
  allocateExperiments: false
}
export const deliveryStates = { confirmed: 1, pending: 0, failed: 0, unknown: 0 }
const emptyBreakdown = { groups: [], count: 0 }
export const deliveredAt = finishedMs - 21 * 86_400_000
export const issue = {
  key: 'release-214',
  id: 'REL-214',
  state: 'confirmed',
  reason: 'stayed-fixed',
  progress: 'delivered',
  attempts: 1,
  deliveredAt,
  windowEndsAt: deliveredAt + 1_209_600_000,
  taskClass: null,
  risk: null
}
export const issueDetail = {
  ...issue,
  followedUpAt: now - 86_400_000,
  checks: 'passed',
  review: 'passed',
  problems: [],
  laterProblem: false,
  cost: totals,
  experimentCost: emptyTotals,
  later: { runs: 0, cost: emptyTotals },
  minutes: null,
  pullRequests: [],
  runs: [{ ...run, durationMs: runDurationMs(run) }],
  experimentRuns: []
}
export const deliveryReport = {
  measures: {
    issues: 1,
    outcomes: deliveryStates,
    perSuccess,
    cost: totals,
    autonomy: { counted: 1, untouched: 0, uncounted: 0 },
    reliability: { firstAttempt: 1, attempts: 1, stopped: 0 },
    duration: { medianMs: finishedMs - startedMs, measured: 1, delivered: 1 }
  },
  quality: {
    delivered: 1,
    checks: { passed: 1, failed: 0, unknown: 0 },
    review: { passed: 1, failed: 0, unknown: 0 },
    problems: {},
    laterProblems: 0
  },
  experiments: { count: 0, cost: emptyTotals, allocated: null },
  elsewhere: { experiments: { count: 0 }, unlinked: { runs: 0 }, orphaned: { count: 0 } },
  later: { runs: 0, cost: emptyTotals },
  human: { minutes: null, recorded: 0, missing: 1 },
  extraCharges: [],
  progress: [
    { stage: 'delivered', issues: 1, outcomes: deliveryStates, runsWithoutWorker: 0, cost: totals }
  ],
  reasons: [{ name: 'confirmed:stayed-fixed', count: 1 }],
  byRevision: emptyBreakdown,
  byTaskClass: emptyBreakdown,
  byRisk: emptyBreakdown
}
export const task = {
  id: 'work-214',
  issues: ['REL-214'],
  state: 'verified',
  reason: 'checks-passed',
  delivery: 'merged',
  firstPass: true,
  attempts: 1,
  cost: totals
}
export const taskDetail = {
  ...task,
  escaped: [],
  elapsedMs: finishedMs - startedMs,
  interventions: 1,
  corrections: 0,
  minutes: null,
  pullRequests: [],
  steps: [
    {
      startedAt: startedMs,
      end: 'completed',
      verdict: { state: task.state, reason: task.reason },
      trace: null,
      cost: totals
    }
  ]
}
export const work = {
  tasks: 1,
  states: { verified: 1, failed: 0, unknown: 0 },
  firstPass: { passed: 1, failed: 0, unknown: 0 },
  escaped: { found: 0, known: 1, unknown: 0 },
  perVerified: perSuccess,
  cost: totals,
  time: { medianMs: finishedMs - startedMs, measured: 1, verified: 1 },
  people: { counted: 1, attended: 1, missing: 0, minutes: null, withMinutes: 0 },
  corrected: 0,
  attempts: { total: 1, verified: 1, failed: 0, unknown: 0, replaced: 0, cost: totals }
}

export const loop = {
  loopId: 'loop-artifacts',
  startedAt: startedMs,
  agent: 'Codex',
  state: 'closed',
  ended: 'verified',
  outcome: { state: issue.state, from: 'issue', reason: issue.reason },
  issueId: issue.id,
  cost
}
export const loopHistory = {
  completeAt: now,
  problem: null,
  isPartial: false,
  unreadable: 0,
  waiting: 0,
  gaps: []
}
export const loopComparison = { groups: [], groupCount: 0, minimum: { loops: 6 }, leftOut: [] }

export const objection = {
  key: 'manifest-mismatch',
  kind: 'check',
  name: 'Packaged files differ from the manifest',
  state: 'unresolved',
  detector: { kind: 'check', id: 'manifest-check' },
  issues: [{ id: issue.id }],
  stageId: 'validate-artifacts',
  firstAt: finishedMs
}
const verificationTime = { measured: 1, missing: 0, ms: 42_000 }
export const verificationReport = {
  issues: 1,
  coverage: { runs: 1, complete: 1, partial: 0 },
  cohorts: emptyBreakdown,
  defects: {
    distinct: 0,
    caught: 0,
    detections: 0,
    shared: 0,
    exclusive: 0,
    reports: 1,
    missed: { count: 0, of: 0, interval: null },
    missesUndecided: 1,
    objections: { total: 1, unresolved: 1, defect: 0, 'false-alarm': 0, disputed: 0, flaky: 0 },
    firstFound: { review: 0, check: 0, 'pull-request': 0, delivery: 0 }
  },
  perCatch: { state: 'no-success' },
  time: { waiting: verificationTime, workers: verificationTime, runners: verificationTime },
  repair: {
    medianMs: null,
    defects: 0,
    verified: 0,
    unchecked: 0,
    open: 0,
    cost: null,
    issues: 0,
    succeeded: { count: 0, of: 0, interval: null }
  },
  spend: {
    verification: totals,
    repair: emptyTotals,
    building: emptyTotals,
    other: emptyTotals,
    run: emptyTotals
  },
  cost: totals,
  laterCost: emptyTotals,
  human: { minutes: null },
  experiments: { count: 0 }
}
