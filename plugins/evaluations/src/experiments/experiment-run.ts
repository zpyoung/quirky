import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { epochMsSchema } from '../evidence/evidence-records'
import type {
  EvaluationRecords,
  Send,
  SendChange,
  StateKey,
  StoredState
} from '../records/evaluation-records'
import { reopenFrozenPlan, type FrozenPlan } from './experiment-plan'
import { foldTrialLedger, type TrialEvent, type TrialLedger } from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'
import { plannedTrial, type PlannedTrial } from './trial-schedule'

export const EXPERIMENT = 'experiment'
export const PLAN_DOCUMENT = 'experiment-plan'
export const VERDICT_DOCUMENT = 'verdict'
/** Lists the digests of an experiment's verdicts under its plan digest, so they are decided once. */
export const EXPERIMENT_VERDICTS = 'experiment-verdicts'

/** Our call and the launcher's own can take 30 s each, so an earlier look could miss the request. */
export const CALL_WINDOW_MS = 60_000
export const LONGEST_WAIT_MS = 300_000

export type ExperimentRun = { records: EvaluationRecords; key: StateKey; frozen: FrozenPlan }

/** One operation ID names one experiment, so a repeated request finds it. */
export function experimentKey(projectKey: string, operationId: string): StateKey {
  const digest = canonicalDigest('experiment', [projectKey, operationId])
  return { projectKey, kind: EXPERIMENT, stateId: `experiment_${digest.slice(0, 40)}` }
}

const workerNoteSchema = z.strictObject({
  /** The bound of its own trial that the worker reached, which is why it was stopped. */
  brokenLimit: z.enum(['time_limit', 'cost_limit']).nullable(),
  /** When we learned that the worker is gone. */
  endedAt: epochMsSchema.nullable()
})

/** What a send row remembers about a worker that did start. */
export type WorkerNote = z.infer<typeof workerNoteSchema>

export const NEW_WORKER: WorkerNote = { brokenLimit: null, endedAt: null }

export function workerNote({ status, reply }: Send): WorkerNote {
  return status === 'unknown' ? NEW_WORKER : workerNoteSchema.parse(reply)
}

/** Nothing waits longer than the limit, so a time beyond it was set before the clock went back. */
export function isDue({ dueAt }: Send, now: number): boolean {
  return dueAt <= now || dueAt > now + LONGEST_WAIT_MS
}

export function openRun(
  records: EvaluationRecords,
  key: StateKey
): { run: ExperimentRun; stored: StoredState } | null {
  const stored = records.state(key)
  if (stored === null) {
    return null
  }
  const digest = stored.documentDigest ?? ''
  const plan = reopenFrozenPlan(records.document(key.projectKey, PLAN_DOCUMENT, digest), digest)
  if (!plan.ok) {
    throw new Error(`experiment_plan_unreadable:${plan.reasons.map(({ code }) => code).join(' ')}`)
  }
  return { run: { records, key, frozen: plan.frozen }, stored }
}

/** Reloads, applies and saves in one transaction, so nothing is decided on an old copy. */
export function changeExperiment<T>(
  { records, key }: ExperimentRun,
  now: number,
  change: (current: { ledger: TrialLedger; sends: readonly Send[] }) => {
    ledger: TrialLedger
    result: T
    isOpen?: boolean
  }
): T {
  return records.transaction(() => {
    const stored = records.state(key)
    if (stored === null) {
      throw new Error('experiment_unknown')
    }
    const before = trialLedgerSchema.parse(stored.state)
    const { ledger, result, isOpen } = change({ ledger: before, sends: records.sends(key) })
    if (ledger !== before || isOpen === false) {
      records.saveState(key, stored.revision, { state: ledger, isOpen: isOpen ?? true, at: now })
    }
    return result
  })
}

export type OpenTrial = {
  ledger: TrialLedger
  send: Send
  sends: readonly Send[]
  trial: PlannedTrial
}

/** A null row stays as it is. */
export type Settled = { ledger: TrialLedger; row: SendChange | null }

/** Folds what an answer means and updates its row together. Null when the row is already closed. */
export function changeTrial<T = null>(
  run: ExperimentRun,
  operationId: string,
  now: number,
  change: (open: OpenTrial) => Settled & { result?: T }
): T | null {
  return changeExperiment<T | null>(run, now, ({ ledger, sends }) => {
    const send = sends.find((row) => row.operationId === operationId)
    const trial = send ? plannedTrial(run.frozen, send.subjectId) : null
    if (!send || trial === null || send.status === 'closed') {
      return { ledger, result: null }
    }
    const { row, result = null, ledger: next } = change({ ledger, send, sends, trial })
    if (row !== null) {
      run.records.moveSend(run.key.projectKey, operationId, send.status, row)
    }
    return { ledger: next, result }
  })
}

export function foldOrThrow(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  event: TrialEvent
): TrialLedger {
  const { ledger: next, outcome } = foldTrialLedger(frozen, ledger, event)
  if (!outcome.ok) {
    const codes = outcome.reasons.map(({ code }) => code).join(' ')
    throw new Error(`trial_event_refused:${event.type}:${codes}`)
  }
  return next
}
