import type {
  BotAssignmentBlocker,
  BotAssignmentEvidence,
  BotAssignmentEvidenceKind
} from '../../shared/bots/bot-assignment-types'
import type { BotAssignmentRow, BotAssignmentStore } from './bot-assignment-store'
import { isSameCommit } from './bot-commit-identity'

/** Blockers that only describe progress; none of them stops a completion. */
const PROGRESS_ONLY: ReadonlySet<BotAssignmentBlocker> = new Set([
  'wake-waiting',
  'worker-disconnected',
  'worker-unverifiable',
  'worker-stop-needed'
])

type Judged = { pass: boolean; fail: boolean; stale: boolean }

function judged(
  evidence: readonly BotAssignmentEvidence[],
  kind: BotAssignmentEvidenceKind,
  headSha: string | null,
  from?: string
): Judged {
  const matching = evidence.filter(
    (entry) => entry.kind === kind && (from === undefined || entry.fromAssignmentId === from)
  )
  const atHead = ({ commitSha }: BotAssignmentEvidence): boolean =>
    headSha !== null && commitSha !== null && isSameCommit(commitSha, headSha)
  const current = matching.filter((entry) => entry.state === 'valid' && atHead(entry))
  return {
    pass: current.some((entry) => entry.verdict === 'pass'),
    fail: current.some((entry) => entry.verdict === 'fail'),
    // a verdict replaced at the head itself was not judged at an older commit
    stale: matching.some((entry) => entry.state === 'stale' && !atHead(entry))
  }
}

/** Review and checks at the implementation's current head; a new commit makes them all stale. */
function implementationBlockers(
  row: BotAssignmentRow,
  store: BotAssignmentStore
): BotAssignmentBlocker[] {
  const evidence = store.evidence(row.assignmentId)
  const review = judged(evidence, 'review', row.headSha)
  const checks = judged(evidence, 'checks', row.headSha)
  const blockers: BotAssignmentBlocker[] = []
  if (review.fail) {
    blockers.push('review-failed')
  } else if (!review.pass) {
    blockers.push('awaiting-review')
  }
  if (checks.fail) {
    blockers.push('checks-failed')
  } else if (!checks.pass) {
    blockers.push('awaiting-checks')
  }
  if ((!review.pass || !checks.pass) && (review.stale || checks.stale)) {
    blockers.push('evidence-stale')
  }
  return blockers
}

/** A review or monitor assignment finishes on evidence it recorded at its subject's head. */
function judgeBlockers(row: BotAssignmentRow, store: BotAssignmentStore): BotAssignmentBlocker[] {
  const subject = row.reviewOf === null ? null : store.get(row.reviewOf)
  if (subject === null) {
    return []
  }
  const evidence = store.evidence(subject.assignmentId)
  if (row.kind === 'review') {
    const review = judged(evidence, 'review', subject.headSha, row.assignmentId)
    if (review.pass || review.fail) {
      return []
    }
    return review.stale ? ['awaiting-review', 'evidence-stale'] : ['awaiting-review']
  }
  const monitor = judged(evidence, 'monitor', subject.headSha, row.assignmentId)
  if (monitor.fail) {
    return ['checks-failed']
  }
  if (monitor.pass) {
    return []
  }
  return monitor.stale ? ['awaiting-monitor', 'evidence-stale'] : ['awaiting-monitor']
}

/** What the work and evidence of one assignment still lack, ignoring its result and children. */
function workBlockers(row: BotAssignmentRow, store: BotAssignmentStore): BotAssignmentBlocker[] {
  switch (row.kind) {
    case 'implement':
      return implementationBlockers(row, store)
    case 'review':
    case 'monitor':
      return judgeBlockers(row, store)
    default:
      return []
  }
}

/**
 * Everything standing between an assignment and its completion. A done child whose evidence went
 * stale, after a new commit, blocks its parent again, so a changed commit or a failed check can
 * never leave a ready result standing above it.
 */
export function assignmentBlockers(
  row: BotAssignmentRow,
  store: BotAssignmentStore,
  now: number
): BotAssignmentBlocker[] {
  const blockers = new Set<BotAssignmentBlocker>()
  const workers = store.workers(row.assignmentId)
  // a worker Quirky could not stop stays on the record until you stop it, canceled or not
  const stopNeeded = workers.some((link) => link.state === 'stop-failed')
  if (row.state === 'canceled') {
    const settled: BotAssignmentBlocker[] = stopNeeded ? ['worker-stop-needed'] : []
    if (row.delegationStop === 'unconfirmed') {
      settled.push('delegation-unconfirmed')
    }
    return settled
  }
  if (stopNeeded) {
    blockers.add('worker-stop-needed')
  }
  const result = store.acceptedResult(row.assignmentId)
  if (row.state === 'open' && result === null) {
    blockers.add('awaiting-result')
  }
  for (const blocker of workBlockers(row, store)) {
    blockers.add(blocker)
  }
  for (const blocker of descendantBlockers(row, store)) {
    blockers.add(blocker)
  }
  if (row.state === 'open' && row.deadlineAt !== null && row.deadlineAt < now) {
    blockers.add('deadline-passed')
  }
  if (row.state === 'open' && row.executor.kind === 'worker') {
    const current = workers.filter((link) => link.attempt === row.attempt)
    if (!current.some((link) => link.state === 'live')) {
      if (current.some((link) => link.state === 'unverifiable')) {
        blockers.add('worker-unverifiable')
      } else if (workers.length > 0) {
        blockers.add('worker-disconnected')
      }
    }
  }
  if (row.state === 'open' && store.hasPendingWake(row.assignmentId)) {
    blockers.add('wake-waiting')
  }
  return [...blockers]
}

function descendantBlockers(
  row: BotAssignmentRow,
  store: BotAssignmentStore
): BotAssignmentBlocker[] {
  const blockers: BotAssignmentBlocker[] = []
  for (const child of store.children(row.assignmentId)) {
    if (child.state === 'canceled') {
      continue
    }
    if (child.state === 'open') {
      blockers.push('children-open')
      continue
    }
    const below = [...workBlockers(child, store), ...descendantBlockers(child, store)]
    if (below.length > 0) {
      blockers.push('evidence-stale', ...below.filter((blocker) => blocker !== 'children-open'))
    }
  }
  return blockers
}

/** The blockers that stop a completion now; empty means the assignment may finish. */
export function completionBlockers(
  row: BotAssignmentRow,
  store: BotAssignmentStore,
  now: number
): BotAssignmentBlocker[] {
  return assignmentBlockers(row, store, now).filter((blocker) => !PROGRESS_ONLY.has(blocker))
}
