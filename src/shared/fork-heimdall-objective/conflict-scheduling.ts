import type { TraceSnapshotSummary } from '../fork-heimdall/tick-trace'
import type { WatcherLedger } from '../fork-heimdall/ledger-types'
import {
  OBJECTIVE_CONFLICT_PATHS_MAX,
  type ObjectiveConflictConstraint,
  type ObjectiveConflictPlanTask,
  type ObjectiveConflictScheduling
} from './conflict-scheduling-types'
import {
  objectiveAttemptDisposition,
  type ObjectiveAttempt,
  type ObjectiveDecisionOutcome
} from './decision-context'
import { RUNNING_DISPATCH_STATES } from './objective-repair-state'
import type { ObjectiveDispatchRecord } from './parallel-types'
import { objectiveGlobsOverlap } from './plan-territory'

/** What the scheduler saw and derived; never written back to the plan's dependencies. */
export type ObjectiveConflictSchedule = {
  mode: 'shadow' | 'enforce'
  revisionId: string
  planTaskKeys: readonly string[]
  readyTaskKeys: readonly string[]
  liveWriterFingerprints: readonly string[]
  constraints: readonly ObjectiveConflictConstraint[]
}

type PathClaim = { files: ReadonlySet<string>; globs: readonly string[] }

type LiveWriter = {
  taskKey: string
  attemptFingerprint: string
  pathSource: ObjectiveConflictConstraint['writerPathSource']
  claim: PathClaim
}

function plannedClaim(task: ObjectiveConflictPlanTask | undefined): PathClaim {
  const territory = (task?.territory ?? []).map((entry) => entry.normalize('NFC'))
  const isGlob = (entry: string): boolean => /[*?]/u.test(entry)
  return {
    files: new Set([
      ...(task?.declaredPaths ?? []).map((path) => path.normalize('NFC')),
      ...territory.filter((entry) => !isGlob(entry))
    ]),
    globs: territory.filter(isGlob)
  }
}

function dispatchClaim(record: ObjectiveDispatchRecord): PathClaim {
  const reported = (record.report?.filesModified ?? []).map((path) => path.normalize('NFC'))
  if (record.state === 'waiting-to-apply' || record.state === 'applying') {
    return { files: new Set(reported), globs: [] }
  }
  const planned = plannedClaim(record.task)
  return {
    files: new Set([
      ...planned.files,
      ...reported,
      ...record.conflictPaths.map((path) => path.normalize('NFC'))
    ]),
    globs: planned.globs
  }
}

function liveWriters(args: {
  dispatches: readonly ObjectiveDispatchRecord[]
  attempts: readonly ObjectiveAttempt[]
  ledger: WatcherLedger
  revisionId: string
  stoppedTaskKeys: ReadonlySet<string>
  tasksByKey: ReadonlyMap<string, ObjectiveConflictPlanTask>
}): LiveWriter[] {
  const writers = new Map<string, LiveWriter>()
  // a crash can leave a dead attempt marked running beside its retry, so the newest record wins
  const projected = args.dispatches
    .filter((record) => record.revisionId === args.revisionId)
    .toSorted((left, right) => left.createdAtMs - right.createdAtMs)
  for (const record of projected) {
    if (RUNNING_DISPATCH_STATES.has(record.state)) {
      writers.set(record.taskKey, {
        taskKey: record.taskKey,
        attemptFingerprint: record.attemptFingerprint,
        pathSource:
          record.state === 'waiting-to-apply' || record.state === 'applying'
            ? 'reported'
            : 'planned',
        claim: dispatchClaim(record)
      })
    }
  }
  // one tick can dispatch several nodes against the same snapshot, so the ledger is newer
  const projectedFingerprints = new Set(projected.map((record) => record.attemptFingerprint))
  const latestAttempts = new Map<string, ObjectiveAttempt['attempt']>()
  for (const { action, attempt } of args.attempts) {
    if (action.kind === 'dispatch-node' && action.revisionId === args.revisionId) {
      latestAttempts.set(action.taskKey, attempt)
    }
  }
  for (const [taskKey, attempt] of latestAttempts) {
    const disposition = objectiveAttemptDisposition(attempt, args.ledger)
    if (
      !projectedFingerprints.has(attempt.fingerprint) &&
      (disposition === 'in-flight' || disposition === 'indeterminate')
    ) {
      writers.set(taskKey, {
        taskKey,
        attemptFingerprint: attempt.fingerprint,
        pathSource: 'planned',
        claim: plannedClaim(args.tasksByKey.get(taskKey))
      })
    }
  }
  return [...writers.values()].filter((writer) => !args.stoppedTaskKeys.has(writer.taskKey))
}

function overlappingGlobs(candidate: PathClaim, writer: PathClaim): string[] {
  const writerEntries = [...writer.files, ...writer.globs]
  return [
    ...candidate.globs.filter((glob) =>
      writerEntries.some((entry) => objectiveGlobsOverlap(glob, entry))
    ),
    ...[...candidate.files].filter((file) =>
      writer.globs.some((glob) => objectiveGlobsOverlap(file, glob))
    )
  ]
}

function constraintAgainst(
  taskKey: string,
  candidate: PathClaim,
  writer: LiveWriter
): ObjectiveConflictConstraint | null {
  const sharedFiles = [...candidate.files].filter((file) => writer.claim.files.has(file))
  const paths = sharedFiles.length > 0 ? sharedFiles : overlappingGlobs(candidate, writer.claim)
  return paths.length === 0
    ? null
    : {
        taskKey,
        writerTaskKey: writer.taskKey,
        writerAttemptFingerprint: writer.attemptFingerprint,
        strength: sharedFiles.length > 0 ? 'hold' : 'prefer-later',
        writerPathSource: writer.pathSource,
        paths: paths.toSorted().slice(0, OBJECTIVE_CONFLICT_PATHS_MAX)
      }
}

/**
 * Derives temporary ordering from the current plan and the writers still running. Every constraint
 * points at live work, never at another waiting task, so they cannot form a cycle.
 */
export function deriveObjectiveConflictSchedule(args: {
  scheduling: ObjectiveConflictScheduling | undefined
  dispatches: readonly ObjectiveDispatchRecord[]
  attempts: readonly ObjectiveAttempt[]
  ledger: WatcherLedger
  revisionId: string
  /** Finished, failed or waiting for a retry: nothing of theirs is still to be applied. */
  stoppedTaskKeys: ReadonlySet<string>
  /** Critical-path order, ties by plan order. */
  readyTaskKeys: readonly string[]
}): ObjectiveConflictSchedule | null {
  const { scheduling, readyTaskKeys, revisionId } = args
  if (!scheduling || scheduling.mode === 'off') {
    return null
  }
  const tasksByKey = new Map(scheduling.tasks.map((task) => [task.taskKey, task]))
  const writers = liveWriters({ ...args, tasksByKey })
  const constraints = readyTaskKeys.flatMap((taskKey) => {
    const claim = plannedClaim(tasksByKey.get(taskKey))
    return writers.flatMap((writer) => {
      const constraint =
        writer.taskKey === taskKey ? null : constraintAgainst(taskKey, claim, writer)
      return constraint ? [constraint] : []
    })
  })
  return {
    mode: scheduling.mode,
    revisionId,
    planTaskKeys: scheduling.tasks.map((task) => task.taskKey),
    readyTaskKeys,
    liveWriterFingerprints: writers.map((writer) => writer.attemptFingerprint),
    constraints
  }
}

/** The dispatch order in force: the given order unless enforcement is on. */
export function conflictAwareTaskOrder(
  readyTaskKeys: readonly string[],
  schedule: ObjectiveConflictSchedule | null
): readonly string[] {
  if (schedule?.mode !== 'enforce') {
    return readyTaskKeys
  }
  const keysWith = (strength: ObjectiveConflictConstraint['strength']): Set<string> =>
    new Set(
      schedule.constraints
        .filter((constraint) => constraint.strength === strength)
        .map((constraint) => constraint.taskKey)
    )
  const held = keysWith('hold')
  const later = keysWith('prefer-later')
  const eligible = readyTaskKeys.filter((taskKey) => !held.has(taskKey))
  return [
    ...eligible.filter((taskKey) => !later.has(taskKey)),
    ...eligible.filter((taskKey) => later.has(taskKey))
  ]
}

const TRACE_PATHS_MAX = 8

function tracePaths(paths: readonly string[]): string[] {
  const omitted = paths.length - TRACE_PATHS_MAX
  return omitted > 0 ? [...paths.slice(0, TRACE_PATHS_MAX), `+${omitted} more`] : [...paths]
}

/** Adds the tasks an enforced schedule is making wait to a decision that dispatches nothing. */
export function explainHeldTasks(
  outcome: ObjectiveDecisionOutcome,
  schedule: ObjectiveConflictSchedule | null
): ObjectiveDecisionOutcome {
  if (schedule?.mode !== 'enforce' || !('considered' in outcome)) {
    return outcome
  }
  const held = schedule.constraints
    .filter((constraint) => constraint.strength === 'hold')
    .map((constraint) => ({
      phase: 'conflict-scheduling',
      reason: 'held-for-live-writer',
      detail: `${constraint.taskKey} waits for ${constraint.writerTaskKey}: ${tracePaths(constraint.paths).join(', ')}`
    }))
  return { ...outcome, considered: [...outcome.considered, ...held] }
}

/** Decision-trace view: timestamps, not running durations, so an unchanged wait still groups. */
export function summarizeConflictScheduling(
  scheduling: ObjectiveConflictScheduling | undefined
): TraceSnapshotSummary {
  if (!scheduling) {
    return {}
  }
  return {
    conflictScheduling: {
      mode: scheduling.mode,
      ...(scheduling.problem === null ? {} : { problem: scheduling.problem }),
      waits: scheduling.records.map((record) => ({
        task: record.taskKey,
        writer: record.writerTaskKey,
        revisionId: record.revisionId,
        mode: record.mode,
        reason: record.strength === 'hold' ? 'same-file' : 'overlapping-globs',
        writerPathSource: record.writerPathSource,
        paths: tracePaths(record.paths),
        sinceMs: record.sinceMs,
        blockedMs: record.releasedAtMs === null ? null : record.releasedAtMs - record.sinceMs,
        releaseReason: record.releaseReason,
        taskChangedPaths: record.taskChangedPaths && tracePaths(record.taskChangedPaths),
        writerChangedPaths: record.writerChangedPaths && tracePaths(record.writerChangedPaths)
      }))
    }
  }
}
