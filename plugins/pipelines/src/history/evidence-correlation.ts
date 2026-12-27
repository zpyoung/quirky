// Read-only correlation of one run's v2 evidence records: which tested digest each check and
// review belongs to, and whether a later output for the same run, stage and member invalidated
// it. Derived from the exported records alone, so a v1 consumer, a disabled trace store or a
// withdrawn history changes nothing here; it decides no gate and leaks no worker notes, finding
// bodies or transcripts, only record keys, digests they already carry, and outcomes. Heads are
// compared only within one stage and member: a later stage's output never invalidates an
// earlier stage's verdict, and out-of-order delivery never regresses the newest head.
import {
  knownValue,
  type CheckStanding,
  type CorrelatedCheck,
  type CorrelatedReview,
  type EvidenceRecord,
  type StageAttemptCorrelation
} from '../contracts/replay-records-v2'

export type {
  CheckStanding,
  CorrelatedCheck,
  CorrelatedReview,
  StageAttemptCorrelation
} from '../contracts/replay-records-v2'

type MemberRecord =
  | Extract<EvidenceRecord, { record: 'attempt' }>
  | Extract<EvidenceRecord, { record: 'launch' }>
  | Extract<EvidenceRecord, { record: 'output' }>
  | Extract<EvidenceRecord, { record: 'check' }>
  | Extract<EvidenceRecord, { record: 'review' }>
  | Extract<EvidenceRecord, { record: 'finding' }>
  | Extract<EvidenceRecord, { record: 'resolution' }>

const isMemberRecord = (record: EvidenceRecord): record is MemberRecord =>
  record.record !== 'decision' && record.record !== 'unreadable'

const MAX_CHECKS_PER_ATTEMPT = 512
/**
 * Most records one correlation may scan. Checked against the ledger's key count before any
 * history loads; past it the answer is truncated with no attempts, so a partial scan can
 * never present a stale pass as current.
 */
export const MAX_CORRELATION_RECORDS = 8192
export const MAX_CORRELATION_ATTEMPTS = 2048
const MAX_FINDINGS_PER_ATTEMPT = 512

function checkDigest(record: Extract<MemberRecord, { record: 'check' }>): {
  digest: string | null
  git: boolean
} {
  const { input } = record.result
  if (input.kind === 'git-worktree') {
    return { digest: input.head, git: true }
  }
  if (input.kind === 'folder-manifest') {
    return { digest: input.manifest, git: false }
  }
  if (input.kind === 'unsaved-buffer') {
    return { digest: input.buffer, git: false }
  }
  return { digest: null, git: false }
}

function standingFor(
  tested: string | null,
  git: boolean,
  latestHead: string | null,
  conflicted: boolean
): CheckStanding {
  if (tested === null) {
    return 'unknown'
  }
  if (!git) {
    return 'unverified-input'
  }
  if (latestHead === null || conflicted) {
    return 'unknown'
  }
  return tested === latestHead ? 'current' : 'invalidated'
}

type OutputClaim = { attempt: number; at: string; key: string; head: string | null }

/** The newest output claim order: attempt, then time, then key. Delivery order never decides. */
function newestClaim(claims: readonly OutputClaim[]): OutputClaim | null {
  let newest: OutputClaim | null = null
  for (const claim of claims) {
    if (
      newest === null ||
      claim.attempt > newest.attempt ||
      (claim.attempt === newest.attempt &&
        (claim.at > newest.at || (claim.at === newest.at && claim.key > newest.key)))
    ) {
      newest = claim
    }
  }
  return newest
}

function hasConflict(claims: readonly OutputClaim[], newest: OutputClaim | null): boolean {
  if (newest === null || newest.head === null) {
    return false
  }
  return claims.some(
    (claim) =>
      claim.attempt === newest.attempt && claim.at === newest.at && claim.head !== newest.head
  )
}

/**
 * Correlates evidence records by run, stage, member and attempt. A check or review keeps
 * `current` only when the digest it tested is still that stage and member's newest output
 * head; a correction in the same stage invalidates the earlier pass instead of inheriting
 * it, while another stage's head is never compared. Duplicate deliveries of one record key
 * count once, whatever order records arrive in. Conflicting newest outputs, missing
 * attempt/launch/output records and groups with no Git-tied verification report reduced
 * coverage instead of silently passing or dropping.
 */
export function correlateStageEvidence(
  records: readonly EvidenceRecord[],
  runId: string
): {
  attempts: StageAttemptCorrelation[]
  unreadableKeys: string[]
} {
  const seen = new Set<string>()
  const unreadableKeys: string[] = []
  const groups = new Map<string, MemberRecord[]>()
  const claimsByStageMember = new Map<string, OutputClaim[]>()
  for (const record of records) {
    if (seen.has(record.key)) {
      continue
    }
    seen.add(record.key)
    if (record.record === 'unreadable') {
      unreadableKeys.push(record.key)
      continue
    }
    if (!isMemberRecord(record)) {
      continue
    }
    const groupKey = JSON.stringify([
      record.stageId,
      record.member.key,
      record.member.host,
      knownValue(record.attempt)
    ])
    const group = groups.get(groupKey)
    if (group) {
      group.push(record)
    } else {
      groups.set(groupKey, [record])
    }
    if (record.record === 'output') {
      const claimKey = JSON.stringify([record.stageId, record.member.key, record.member.host])
      const claims = claimsByStageMember.get(claimKey)
      const claim: OutputClaim = {
        attempt: knownValue(record.attempt) ?? -1,
        at: record.at,
        key: record.key,
        head: knownValue(record.head)
      }
      if (claims) {
        claims.push(claim)
      } else {
        claimsByStageMember.set(claimKey, [claim])
      }
    }
  }
  const attempts: StageAttemptCorrelation[] = []
  for (const group of groups.values()) {
    const first = group[0]
    const attempt = knownValue(first.attempt)
    const claimKey = JSON.stringify([first.stageId, first.member.key, first.member.host])
    const claims = claimsByStageMember.get(claimKey) ?? []
    const newest = newestClaim(claims)
    const conflicted = hasConflict(claims, newest)
    const head = newest?.head ?? null
    const attemptRecord = group.find((record) => record.record === 'attempt')
    const launched = group.some(
      (record) => record.record === 'launch' && record.outcome === 'started'
    )
    const output = group.some((record) => record.record === 'output')
    const checks: CorrelatedCheck[] = []
    const reviews: CorrelatedReview[] = []
    const findingIds: string[] = []
    let truncated = false
    for (const record of group) {
      if (record.record === 'check') {
        const tested = checkDigest(record)
        if (checks.length >= MAX_CHECKS_PER_ATTEMPT) {
          truncated = true
          continue
        }
        checks.push({
          key: record.key,
          outcome: record.outcome,
          standing: standingFor(tested.digest, tested.git, head, conflicted),
          testedDigest: tested.digest
        })
      } else if (record.record === 'review') {
        const tested = knownValue(record.commit)
        if (reviews.length >= MAX_CHECKS_PER_ATTEMPT) {
          truncated = true
          continue
        }
        reviews.push({
          key: record.key,
          outcome: record.outcome,
          standing: standingFor(tested, tested !== null, head, conflicted),
          testedDigest: tested
        })
      } else if (record.record === 'finding') {
        if (findingIds.length >= MAX_FINDINGS_PER_ATTEMPT) {
          truncated = true
        } else if (!findingIds.includes(record.findingId)) {
          findingIds.push(record.findingId)
        }
      }
    }
    const gitTied =
      checks.some(({ standing }) => standing === 'current' || standing === 'invalidated') ||
      reviews.some(({ standing }) => standing === 'current' || standing === 'invalidated')
    const hasVerifiable = checks.length + reviews.length === 0 || gitTied
    const coverage =
      attempt === null
        ? 'unknown'
        : attemptRecord && launched && output && !conflicted && !truncated && hasVerifiable
          ? 'complete'
          : 'partial'
    attempts.push({
      runId,
      stageId: first.stageId,
      memberKey: first.member.key,
      memberHost: first.member.host,
      attempt,
      parentAttemptKey: attemptRecord?.parent ?? null,
      resetReason: attemptRecord?.resetReason ?? null,
      testedDigest: head,
      coverage,
      checks,
      reviews,
      findingIds
    })
  }
  attempts.sort(
    (left, right) =>
      left.stageId.localeCompare(right.stageId) ||
      left.memberKey.localeCompare(right.memberKey) ||
      left.memberHost.localeCompare(right.memberHost) ||
      (left.attempt ?? Infinity) - (right.attempt ?? Infinity)
  )
  return { attempts, unreadableKeys }
}
