import { canonicalDigest } from '../evidence/canonical-digest'
import { decisionReason, type Actor } from '../evidence/evidence-records'
import { findRecorded, recordedKey, type RecordedStore } from '../experiments/attempt-recording'
import type { FrozenPlan } from '../experiments/experiment-plan'
import {
  changeExperiment,
  experimentKey,
  foldOrThrow,
  openRun
} from '../experiments/experiment-run'
import { openExperiment, saveVerdicts } from '../experiments/experiment-runner'
import { decideExperiment } from '../experiments/experiment-verdict'
import { HIDDEN_TESTS } from '../experiments/hidden-test-scorer'
import {
  conditionStatus,
  experimentDraft,
  recordedPlanSchema,
  type RecordedCase
} from '../experiments/recorded-plan'
import type { TrialLedger } from '../experiments/trial-ledger'
import type { TrialResult } from '../experiments/trial-result'
import { buildTrialSchedule, type PlannedTrial } from '../experiments/trial-schedule'

const OPERATION = 'sample'
const FAMILIES = 30
const REQUIRED = 'ignores-late-result'
const OTHER = 'keeps-order'
const MINUTE = 60_000

const arm = (id: string, name: string, setup: string) => ({ id, name, setup })

const file = recordedPlanSchema.parse({
  format: 'quirky.recorded-experiment',
  version: 1,
  name: 'Sample: four changes to a Bug fix setup',
  purpose: 'search',
  scope: 'pipeline',
  intendedChange: 'Which change to the setup fixes more bugs without breaking anything?',
  author: { kind: 'agent', id: 'sample-author' },
  taskClass: 'bug-fix',
  risk: 'medium',
  baseline: arm('current', 'Current setup', 'Plan, fix and test in one session.'),
  candidates: [
    arm('cheaper', 'Cheaper model', 'The current setup with a cheaper model.'),
    arm('same', 'Longer prompt', 'The current setup with a longer prompt.'),
    arm('better', 'Test first', 'Write a failing test before the fix.'),
    arm('few', 'Two agents', 'Two agents work side by side.')
  ],
  sharedSettings: 'Written by hand. No agent or model produced these attempts.',
  metrics: [
    { id: 'hidden-tests-passed', role: 'primary', tolerance: 0.2 },
    { id: 'cost', role: 'observed', tolerance: 0 },
    { id: 'time', role: 'observed', tolerance: 0 }
  ],
  constraints: [`check:${REQUIRED}`],
  repetitions: 1,
  confidence: 0.9,
  minimumEvidence: { units: 20, maximumOmittedShare: 0.1 },
  limits: { costMicros: 5_000_000 },
  trialTimeoutMs: 30 * MINUTE,
  environment: 'Sample',
  providers: 'Sample',
  seed: 'sample'
})

type Script = { failed: string[]; isTimeout?: boolean; costMicros: number; minutes: number }

/** Null stands for an attempt that nobody made. */
function scriptOf(armId: string, number: number): Script | null {
  const usual: Script = {
    failed: number % 5 === 0 ? [] : [OTHER],
    costMicros: 900_000 + (number % 7) * 40_000,
    minutes: 8 + (number % 5)
  }
  switch (armId) {
    case 'cheaper':
      return {
        ...usual,
        failed: number === 7 || number === 22 ? [REQUIRED] : usual.failed,
        costMicros: Math.round(usual.costMicros * 0.4)
      }
    case 'better':
      return number === 11
        ? { failed: [OTHER], isTimeout: true, costMicros: 2_100_000, minutes: 30 }
        : { ...usual, failed: [], minutes: usual.minutes + 3 }
    case 'few':
      return number < 5 ? { ...usual, failed: [] } : null
    default:
      return usual
  }
}

const cases = Array.from({ length: FAMILIES }, (_, index): RecordedCase => {
  const number = index + 1
  return {
    taskId: `sample-${number}`,
    inputDigest: canonicalDigest('sample-case', number),
    family: `sample-family-${number}`,
    label: number % 2 === 0 ? 'clean-control' : 'defect',
    taskClass: file.taskClass,
    risk: file.risk,
    checks: [REQUIRED, OTHER]
  }
})

function sampleResult(
  { plan, digest }: FrozenPlan,
  { operationId, caseId }: PlannedTrial,
  { failed, isTimeout = false, minutes }: Script,
  at: number
): TrialResult {
  const about = cases.find(({ taskId }) => taskId === caseId) ?? cases[0]
  return {
    version: 1,
    operationId,
    planDigest: digest,
    status: isTimeout ? 'timeout' : 'completed',
    inputDigest: about.inputDigest,
    handoffDigest: null,
    isolatedSession: true,
    runtime: { environment: plan.basis.environment, providers: plan.basis.providers },
    measurements: {
      'hidden-tests-passed': { value: failed.length === 0 ? 1 : 0, quality: 'reported' },
      time: { value: minutes * MINUTE, quality: 'reported' }
    },
    constraints: file.constraints.map((id) => ({
      id,
      status: conditionStatus(id, about, failed),
      reason: null
    })),
    evidence: [
      {
        id: `sample-${operationId}`,
        digest: null,
        quality: 'reported',
        partition: plan.basis.partition,
        nature: 'simulated',
        origin: 'independent',
        observedAt: at
      }
    ],
    failureReason: isTimeout ? 'time_limit' : null,
    interventionMs: null,
    repairs: null,
    finishedAt: at
  }
}

function runSample(frozen: FrozenPlan, opened: TrialLedger, now: number): TrialLedger {
  return buildTrialSchedule(frozen).reduce((ledger, trial) => {
    const { operationId } = trial
    const script = scriptOf(trial.armId, Number(trial.caseId.slice('sample-'.length)))
    if (!script) {
      const reason = decisionReason('recording_missing', operationId)
      return foldOrThrow(frozen, ledger, { type: 'cancel', operationId, reason, now })
    }
    return (
      [
        { type: 'reserve', operationId, now },
        { type: 'dispatch', operationId, now },
        {
          type: 'usage',
          operationId,
          cumulativeMicros: script.costMicros,
          quality: 'reported',
          final: true,
          activeMs: script.minutes * MINUTE,
          now
        },
        { type: 'record', result: sampleResult(frozen, trial, script, now), now }
      ] as const
    ).reduce((current, event) => foldOrThrow(frozen, current, event), ledger)
  }, opened)
}

/** Shows what an experiment looks like. It is simulated, so it can never become evidence. */
export function addSampleExperiment(store: RecordedStore, by: Actor, now: number): string {
  const { records, projectKey } = store
  const { stateId } = experimentKey(projectKey, OPERATION)
  if (findRecorded(store, stateId)) {
    return stateId
  }
  const digest = canonicalDigest('sample-dataset', FAMILIES)
  const plan = experimentDraft(file, projectKey, { id: 'sample', revision: 1, digest }, cases)
  return records.transaction(() => {
    const opened = openExperiment(
      records,
      { nature: 'simulated', enforcesLimits: true },
      {
        projectKey,
        operationId: OPERATION,
        draft: {
          ...plan,
          nature: 'simulated',
          limits: { ...plan.limits, bounds: 'enforced' }
        }
      },
      now
    )
    const run = opened.ok ? openRun(records, opened.key)?.run : null
    if (!run) {
      throw new Error('sample_not_opened')
    }
    const { frozen } = run
    changeExperiment(run, now, ({ ledger: before }) => {
      const ledger = runSample(frozen, before, now)
      const verdicts = decideExperiment({ frozen, ledger, evaluator: HIDDEN_TESTS, decidedAt: now })
      saveVerdicts(records, projectKey, frozen.digest, verdicts, now)
      return { ledger, result: null, isOpen: false }
    })
    const key = recordedKey(store, stateId)
    const state = {
      version: 1,
      operationId: OPERATION,
      file,
      addedBy: by,
      approval: null,
      scoresWhatIsThere: false,
      isSample: true
    }
    records.openState(key, { documentDigest: null, state, at: now })
    records.saveState(key, 1, { state, isOpen: false, at: now })
    return stateId
  })
}
