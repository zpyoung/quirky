import {
  getAttemptDisposition,
  type AttemptDisposition
} from '../fork-heimdall/attempt-fingerprint'
import {
  getInFlightAttempts,
  getLatestAttemptForFingerprint,
  getLatestAttempts,
  getLatestEscalations,
  getUnresolvedAttempts
} from '../fork-heimdall/ledger-queries'
import type {
  AttemptEntry,
  EscalationEntry,
  KernelAction,
  WatcherLedger
} from '../fork-heimdall/ledger-types'
import { hostedReviewAttemptFingerprint } from './action-identity'
import type {
  HostedReviewAttemptEntry,
  HostedReviewFixAttribution,
  HostedReviewPreparedCommit,
  HostedReviewSitterAction,
  HostedReviewSitterActionKind,
  HostedReviewSitterActionResult,
  PrepareConflictResolutionAction,
  PrepareFixAction,
  PublishFixAction
} from './types'

const HOSTED_REVIEW_ACTION_KINDS: Record<HostedReviewSitterActionKind, true> = {
  'rerun-check': true,
  'prepare-fix': true,
  'publish-fix': true,
  'prepare-conflict-resolution': true,
  'publish-conflict-resolution': true,
  'update-branch': true,
  merge: true,
  enqueue: true
}

function isHostedReviewActionKind(kind: string): kind is HostedReviewSitterActionKind {
  return Object.hasOwn(HOSTED_REVIEW_ACTION_KINDS, kind)
}

function isHostedReviewAction(action: KernelAction): action is HostedReviewSitterAction {
  return (
    isHostedReviewActionKind(action.kind) &&
    typeof action.headSha === 'string' &&
    typeof action.reviewUrl === 'string'
  )
}

function isHostedReviewActionResult(value: unknown): value is HostedReviewSitterActionResult {
  if (!value || typeof value !== 'object' || !('kind' in value)) {
    return false
  }
  switch (value.kind) {
    case 'none':
    case 'rerun-requested':
      return true
    case 'worker-dispatched':
      return 'dispatchId' in value && typeof value.dispatchId === 'string'
    case 'published':
      return 'resultingHeadSha' in value && typeof value.resultingHeadSha === 'string'
    default:
      return false
  }
}

function isHostedReviewAttemptEntry(entry: AttemptEntry): entry is HostedReviewAttemptEntry {
  return (
    isHostedReviewAction(entry.action) &&
    (entry.result === undefined || isHostedReviewActionResult(entry.result))
  )
}

function asHostedReviewAttempt(entry: AttemptEntry): HostedReviewAttemptEntry | null {
  if (isHostedReviewAttemptEntry(entry)) {
    return entry
  }
  if (entry.action.kind !== 'prepare-fix' && entry.action.kind !== 'prepare-conflict-resolution') {
    return null
  }
  // a settled preparation's result is its worker's free-form report, not an action result
  const { result: _workerReport, ...preparation } = entry
  return isHostedReviewAttemptEntry(preparation) ? preparation : null
}

export function getLatestHostedReviewAttempts(
  ledger: WatcherLedger
): readonly HostedReviewAttemptEntry[] {
  return getLatestAttempts(ledger)
    .map(asHostedReviewAttempt)
    .filter((entry): entry is HostedReviewAttemptEntry => entry !== null)
}

export function getHostedReviewAttemptDisposition(
  ledger: WatcherLedger,
  action: HostedReviewSitterAction
): AttemptDisposition {
  return getAttemptDisposition(ledger, hostedReviewAttemptFingerprint(action))
}

export function getCompletedHostedReviewAttempt(
  ledger: WatcherLedger,
  action: HostedReviewSitterAction
): HostedReviewAttemptEntry | null {
  if (getHostedReviewAttemptDisposition(ledger, action) !== 'completed') {
    return null
  }
  const entry = getLatestAttemptForFingerprint(ledger, hostedReviewAttemptFingerprint(action))
  return entry ? asHostedReviewAttempt(entry) : null
}

function getCompletedPreparationForCommit(
  ledger: WatcherLedger,
  preparedCommit: HostedReviewPreparedCommit | null,
  headSha: string,
  match: (action: HostedReviewSitterAction) => boolean
): HostedReviewAttemptEntry | null {
  if (!preparedCommit || preparedCommit.sourceHeadSha !== headSha) {
    return null
  }
  const entry = getLatestHostedReviewAttempts(ledger).findLast(
    ({ action, fingerprint }) =>
      fingerprint === preparedCommit.preparationAttemptFingerprint &&
      action.headSha === headSha &&
      match(action)
  )
  return entry && getAttemptDisposition(ledger, entry.fingerprint) === 'completed' ? entry : null
}

/** Matches without the base tip in the fingerprint: a check fix depends only on its head and failure. */
export function getCompletedFixPreparationForCommit(
  ledger: WatcherLedger,
  preparation: PrepareFixAction,
  preparedCommit: HostedReviewPreparedCommit | null
): HostedReviewAttemptEntry | null {
  return getCompletedPreparationForCommit(
    ledger,
    preparedCommit,
    preparation.headSha,
    (action) =>
      action.kind === 'prepare-fix' &&
      action.checkKey === preparation.checkKey &&
      action.failureSignature === preparation.failureSignature
  )
}

/** Finds an owner's retry too, whose evidenceKey differs from the canonical preparation's. */
export function getCompletedConflictPreparationForCommit(
  ledger: WatcherLedger,
  preparation: PrepareConflictResolutionAction,
  preparedCommit: HostedReviewPreparedCommit | null
): HostedReviewAttemptEntry | null {
  return getCompletedPreparationForCommit(
    ledger,
    preparedCommit,
    preparation.headSha,
    (action) =>
      action.kind === 'prepare-conflict-resolution' && action.baseSha === preparation.baseSha
  )
}

/** Follows the prepared commit across base moves, so a pushed fix is not proposed again. */
export function getFixPublicationDisposition(
  ledger: WatcherLedger,
  publication: PublishFixAction
): AttemptDisposition {
  const entry = getLatestHostedReviewAttempts(ledger).findLast(
    ({ action }) =>
      action.kind === 'publish-fix' &&
      action.preparationActionId === publication.preparationActionId &&
      action.preparedCommitSha === publication.preparedCommitSha
  )
  return entry ? getAttemptDisposition(ledger, entry.fingerprint) : 'unseen'
}

/** The dispatch a worker-backed action's latest ledger attempt ran under, if any. */
export function getHostedReviewAttemptDispatchId(
  ledger: WatcherLedger,
  action: HostedReviewSitterAction
): string | null {
  return (
    getLatestAttemptForFingerprint(ledger, hostedReviewAttemptFingerprint(action))?.dispatchId ??
    null
  )
}

export function getUnresolvedHostedReviewAttempts(
  ledger: WatcherLedger
): readonly HostedReviewAttemptEntry[] {
  return getUnresolvedAttempts(ledger)
    .map(asHostedReviewAttempt)
    .filter((entry): entry is HostedReviewAttemptEntry => entry !== null)
}

export function getInFlightHostedReviewAttempts(
  ledger: WatcherLedger
): readonly HostedReviewAttemptEntry[] {
  return getInFlightAttempts(ledger)
    .map(asHostedReviewAttempt)
    .filter((entry): entry is HostedReviewAttemptEntry => entry !== null)
}

/**
 * True when some in-flight attempt matches, independent of its evidenceKey. An owner's retry-rung
 * mints a fresh evidenceKey for the same kind/head, so the canonical fingerprint stays `unresolved`
 * while the retry is running; deciding by fingerprint alone would re-deviate on top of it.
 */
export function hasInFlightHostedReviewAttemptMatching(
  ledger: WatcherLedger,
  match: (action: HostedReviewSitterAction) => boolean
): boolean {
  return getInFlightHostedReviewAttempts(ledger).some((entry) => match(entry.action))
}

export function getHostedReviewEscalations(ledger: WatcherLedger): readonly EscalationEntry[] {
  return getLatestEscalations(ledger)
}

function isHostedReviewFixAttribution(value: unknown): value is HostedReviewFixAttribution {
  if (
    !value ||
    typeof value !== 'object' ||
    !('sourceHeadSha' in value) ||
    !('producedHeadSha' in value) ||
    !('preparedCommitSha' in value) ||
    !('checkKey' in value) ||
    !('failureSignature' in value) ||
    !('publishActionId' in value)
  ) {
    return false
  }
  return (
    typeof value.sourceHeadSha === 'string' &&
    typeof value.producedHeadSha === 'string' &&
    typeof value.preparedCommitSha === 'string' &&
    typeof value.checkKey === 'string' &&
    typeof value.failureSignature === 'string' &&
    typeof value.publishActionId === 'string'
  )
}

export function getHostedReviewFixAttributions(
  ledger: WatcherLedger
): readonly HostedReviewFixAttribution[] {
  return ledger.entries.flatMap((entry) =>
    entry.kind === 'evidence' &&
    entry.evidenceKind === 'fix-attribution' &&
    isHostedReviewFixAttribution(entry.payload)
      ? [entry.payload]
      : []
  )
}
