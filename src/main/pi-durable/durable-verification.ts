import type { VerificationChecklist, VerificationItem } from '../../shared/verification-checklist'

export type PiDurableVerificationVerdict = {
  status: 'passed' | 'failed' | 'pending' | 'unavailable'
  /** Digest of the workspace inputs the verdict was judged on; null when they could not be read. */
  revisionDigest: string | null
  failures: { id: string; title: string }[]
  pending: { id: string; title: string }[]
  /** Corrections the shared host budget still allows this request; null when it cannot be told. */
  correctionsLeft: number | null
  /** True only when the host reserved one correction against the shared budget for this answer. */
  correctionAllowed: boolean
  correctionOperationId: string | null
  reason: string | null
}

function named(item: VerificationItem): { id: string; title: string } {
  return { id: item.id, title: item.title }
}

const base = (
  status: PiDurableVerificationVerdict['status'],
  revisionDigest: string | null,
  correctionsLeft: number | null,
  failures: PiDurableVerificationVerdict['failures'],
  pending: PiDurableVerificationVerdict['pending'],
  reason: string | null
): PiDurableVerificationVerdict => ({
  status,
  revisionDigest,
  failures,
  pending,
  correctionsLeft,
  correctionAllowed: false,
  correctionOperationId: null,
  reason
})

/**
 * Turns the host check plan's checklist for the current revision into the verdict a durable
 * answer is held to. Certification is positive only: a known revision digest, at least one
 * passed check, and no failed, contradicted, pending, stale, canceled, unavailable or
 * unverified item (skipped checks are the only other status, and they certify nothing either
 * way). Pending evidence waits; everything short of that is honestly unavailable, and an
 * advisory warning that is not a blocker spends no correction.
 */
export function durableVerificationVerdict(
  checklist: VerificationChecklist | null,
  revisionDigest: string | null,
  correctionsLeft: number | null
): PiDurableVerificationVerdict {
  if (!checklist) {
    return base('unavailable', revisionDigest, correctionsLeft, [], [], 'no-check-plan')
  }
  const contradicted = new Set(
    (checklist.claim?.warnings ?? [])
      .filter((warning) => warning.kind === 'contradicted')
      .map((warning) => warning.item)
  )
  const failures = checklist.items
    .filter((item) => item.status === 'failed' || contradicted.has(item.id))
    .map(named)
  const pending = checklist.items.filter((item) => item.status === 'pending').map(named)
  if (failures.length > 0) {
    return base('failed', revisionDigest, correctionsLeft, failures, pending, null)
  }
  if (pending.length > 0) {
    return base('pending', revisionDigest, correctionsLeft, failures, pending, 'checks-pending')
  }
  if (!revisionDigest) {
    return base('unavailable', null, correctionsLeft, failures, pending, 'revision-unknown')
  }
  const uncertified = checklist.items.filter(
    (item) =>
      item.status === 'stale' ||
      item.status === 'canceled' ||
      item.status === 'unavailable' ||
      item.status === 'unverified'
  )
  if (uncertified.length > 0) {
    return base('unavailable', revisionDigest, correctionsLeft, failures, pending, 'not-certified')
  }
  if (!checklist.items.some((item) => item.status === 'passed')) {
    return base(
      'unavailable',
      revisionDigest,
      correctionsLeft,
      failures,
      pending,
      'nothing-verified'
    )
  }
  return base('passed', revisionDigest, correctionsLeft, failures, pending, null)
}

/** A live read of whether a newer person instruction is waiting: true waits, false clears,
 *  null means the journal could not be read (lost session) and must suppress correction. */
export type PiDurablePersonWaiting = () => boolean | null

/** Resolves that live predicate for one session, or null when it cannot be read. */
export type PiDurablePersonWaitingRead = (
  sessionId: string
) => PiDurablePersonWaiting | null | Promise<PiDurablePersonWaiting | null>

/**
 * Resolves the live person-waiting predicate for one correction decision. An absent read is
 * the legacy no-service path and never waits; a read that fails or yields no predicate
 * resolves to the unknown predicate, so a delayed wake cannot spend ahead of an
 * instruction nobody could read.
 */
export async function durablePersonWaiting(
  read: PiDurablePersonWaitingRead | undefined,
  sessionId: string
) {
  if (read === undefined) {
    return () => false
  }
  const live = await Promise.resolve()
    .then(() => read(sessionId))
    .catch(() => null)
  return live ?? (() => null)
}

/**
 * Whether a reserved correction may still be spent after the async decision: not stopped,
 * no newer person instruction waiting (or unknown), and the files are still the revision
 * the verdict was judged on. Anything else suppresses the correction.
 */
export function durableCorrectionAllowed(
  waiting: PiDurablePersonWaiting,
  stopped: boolean,
  filesNow: string | null,
  revisionDigest: string | null
) {
  if (stopped) {
    return false
  }
  let current: boolean | null
  try {
    current = waiting()
  } catch {
    return false
  }
  return current === false && filesNow !== null && filesNow === revisionDigest
}
