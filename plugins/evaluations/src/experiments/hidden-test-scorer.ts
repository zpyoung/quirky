import { DatasetProblem } from '../dataset/case-store'
import type { Actor } from '../evidence/evidence-records'
import { evaluatorCases, subjectOf } from './experiment-approval'
import { attemptPlan } from './attempt-folders'
import { loadRecording, recordedOrdinals, type RecordedStore } from './attempt-recording'
import { conditionStatus, recordedArms, statedCondition } from './recorded-plan'
import type { FindRecording } from './recorded-launcher'
import type { TrialScorer } from './trial-ports'
import type { TrialResult } from './trial-result'
import { buildTrialSchedule } from './trial-schedule'

/** Quirky's own tests judge every attempt, so neither the agent nor its author does. */
export const HIDDEN_TESTS: Actor = { kind: 'plugin', id: 'quirky.evaluations' }

type Approved = NonNullable<ReturnType<typeof attemptPlan>>
export type OpenStore = <T>(work: (store: RecordedStore) => Promise<T>) => Promise<T>

/** One pass over the tests of an experiment, however many ask. A new worker has none running. */
const testing = new Map<string, Promise<void>>()

export function forgetTestPasses(): void {
  testing.clear()
}

const attemptId = (taskId: string, subject: string, attempt: number): string =>
  `${taskId} ${subject} ${attempt}`

function subjectsOf({ value }: Approved): Map<string, string> {
  return new Map(recordedArms(value.file).map((arm) => [arm.id, subjectOf(arm)]))
}

function resultsOf(store: RecordedStore, { approval }: Approved) {
  return new Map(
    store.datasets.experiments
      .evaluatorResults(approval.datasetExperimentId)
      .map((result) => [attemptId(result.taskId, result.subject, result.attempt), result])
  )
}

/** Attempts whose hidden tests haven't run. None once a case is erased, because then none can. */
export function untestedAttempts(store: RecordedStore, experimentId: string) {
  const approved = attemptPlan(store, experimentId)
  if (!approved) {
    return []
  }
  const { datasetExperimentId } = approved.approval
  if (store.datasets.experiments.get(datasetExperimentId).unreplayableReason !== null) {
    return []
  }
  const subjects = subjectsOf(approved)
  const results = resultsOf(store, approved)
  const recorded = recordedOrdinals(store, experimentId)
  return buildTrialSchedule(approved.run.frozen).flatMap(({ ordinal, caseId, armId, repeat }) => {
    const subject = subjects.get(armId) ?? ''
    return recorded.has(ordinal) && !results.has(attemptId(caseId, subject, repeat))
      ? [{ ordinal, taskId: caseId, subject, attempt: repeat, datasetExperimentId }]
      : []
  })
}

/** True once every attempt that was taken has its result, or can never get one. */
export function runHiddenTestsOf(
  openStore: OpenStore,
  projectKey: string,
  experimentId: string
): Promise<void> {
  const key = JSON.stringify([projectKey, experimentId])
  const known = testing.get(key)
  if (known) {
    return known
  }
  const pass = openStore(async (store) => {
    for (const next of untestedAttempts(store, experimentId)) {
      const recording = loadRecording(store, experimentId, next.ordinal)
      if (recording) {
        await store.datasets.experiments.score(
          next.datasetExperimentId,
          next.taskId,
          next.subject,
          recording.change,
          next.attempt
        )
      }
    }
  })
    .catch((error: unknown) => {
      // They wait for a folder to close, and an erased case has no tests any more.
      if (!(error instanceof DatasetProblem)) {
        throw error
      }
    })
    .finally(() => {
      if (testing.get(key) === pass) {
        testing.delete(key)
      }
    })
  testing.set(key, pass)
  return pass
}

/** Reads what the hidden tests said. Null while they haven't run, and asks for them then. */
export function hiddenTestScorer(
  store: RecordedStore,
  approved: Approved,
  find: FindRecording,
  startTests: () => Promise<void>
): TrialScorer {
  const { file } = approved.value
  const { plan, digest } = approved.run.frozen
  const { experiments } = store.datasets
  const { datasetExperimentId } = approved.approval
  const subjects = subjectsOf(approved)
  const results = resultsOf(store, approved)
  const cases = new Map(
    evaluatorCases(store, datasetExperimentId).map((item) => [item.taskId, item])
  )
  return {
    score: async ({ operationId, ordinal, caseId, armId, repeat }): Promise<TrialResult | null> => {
      const about = cases.get(caseId)
      const recording = find(ordinal)
      const tests = results.get(attemptId(caseId, subjects.get(armId) ?? '', repeat))
      const isLost = !recording || experiments.get(datasetExperimentId).unreplayableReason !== null
      if (!about || (!tests && !isLost)) {
        startTests().catch((error: unknown) => console.error('Could not run hidden tests', error))
        return null
      }
      const isJudged = recording !== null && tests !== undefined && tests.outcome !== 'unavailable'
      const status = !isJudged
        ? 'infrastructure-failed'
        : recording.ended === 'timed-out'
          ? 'timeout'
          : 'completed'
      const stated = (kind: 'environment' | 'providers') => {
        const words = recording?.[kind] ?? null
        return words === null ? null : statedCondition(kind, words)
      }
      return {
        version: 1,
        operationId,
        planDigest: digest,
        status,
        inputDigest: recording?.input ?? about.inputDigest,
        handoffDigest: null,
        isolatedSession: recording?.isNewSession ?? false,
        runtime: { environment: stated('environment'), providers: stated('providers') },
        measurements: {
          'hidden-tests-passed': {
            value: isJudged ? (tests.outcome === 'passed' ? 1 : 0) : null,
            quality: isJudged ? 'reported' : 'unavailable'
          },
          time: {
            value: recording?.durationMs ?? null,
            quality: recording?.durationMs == null ? 'unavailable' : 'estimated'
          }
        },
        constraints: file.constraints.map((id) => ({
          id,
          status: isJudged ? conditionStatus(id, about, tests.failedChecks) : 'unknown',
          reason: null
        })),
        evidence: [
          {
            id: `hidden-tests-${operationId}`,
            digest: null,
            quality: isJudged ? 'reported' : 'unavailable',
            partition: plan.basis.partition,
            nature: 'measured',
            origin: 'independent',
            observedAt: tests?.at ?? recording?.at ?? 0
          }
        ],
        failureReason:
          status === 'completed'
            ? null
            : status === 'timeout'
              ? 'time_limit'
              : tests
                ? 'hidden_tests_unavailable'
                : 'case_erased',
        interventionMs: null,
        repairs: recording?.repair?.failedChecks ?? null,
        finishedAt: recording?.at ?? tests?.at ?? 0
      }
    }
  }
}
