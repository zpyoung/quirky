// Read-only correlation of one run's v2 evidence records: which tested digest each check and
// review belongs to, and whether a later output for the same member invalidated it. Derived
// from the exported records alone, so a v1 consumer, a disabled trace store or a withdrawn
// history changes nothing here; it decides no gate and leaks no worker notes, finding bodies
// or transcripts, only record keys, digests they already carry, and outcomes.
import { knownValue, type EvidenceRecord } from '../contracts/replay-records-v2'

export type CheckStanding = 'current' | 'invalidated' | 'unverified-input' | 'unknown'

export type CorrelatedCheck = {
  key: string
  outcome: string
  standing: CheckStanding
  testedDigest: string | null
}

export type CorrelatedReview = {
  key: string
  outcome: string
  standing: CheckStanding
  testedDigest: string | null
}

export type StageAttemptCorrelation = {
  stageId: string
  memberKey: string
  attempt: number | null
  parentAttemptKey: string | null
  resetReason: string | null
  /** Newest output head recorded for this member, or null when no output proves one. */
  testedDigest: string | null
  coverage: 'complete' | 'partial' | 'unknown'
  checks: CorrelatedCheck[]
  reviews: CorrelatedReview[]
  findingIds: string[]
}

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
  latestHead: string | null
): CheckStanding {
  if (tested === null) {
    return 'unknown'
  }
  if (!git) {
    return 'unverified-input'
  }
  if (latestHead === null) {
    return 'unknown'
  }
  return tested === latestHead ? 'current' : 'invalidated'
}

/**
 * Correlates evidence records by member, stage and attempt. A check or review keeps
 * `current` only when the digest it tested is still the member's newest output head; a
 * correction that moved the head invalidates the earlier pass instead of inheriting it.
 * Duplicate deliveries of one record key count once. Attempts whose number nobody recorded,
 * or with no launch/output to tie them to an artifact, are reported at reduced coverage,
 * never silently dropped.
 */
export function correlateStageEvidence(records: readonly EvidenceRecord[]): {
  attempts: StageAttemptCorrelation[]
  unreadableKeys: string[]
} {
  const seen = new Set<string>()
  const unreadableKeys: string[] = []
  const members = new Map<string, MemberRecord[]>()
  const latestHead = new Map<string, string | null>()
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
    const groupKey = JSON.stringify([record.stageId, record.member.key, knownValue(record.attempt)])
    members.set(groupKey, [...(members.get(groupKey) ?? []), record])
    if (record.record === 'output') {
      latestHead.set(record.member.key, knownValue(record.head))
    }
  }
  const attempts: StageAttemptCorrelation[] = []
  for (const group of members.values()) {
    const first = group[0]
    const attempt = knownValue(first.attempt)
    const head = latestHead.get(first.member.key) ?? null
    const attemptRecord = group.find((record) => record.record === 'attempt')
    const launched = group.some(
      (record) => record.record === 'launch' && record.outcome === 'started'
    )
    const output = group.some((record) => record.record === 'output')
    const coverage =
      attempt === null ? 'unknown' : attemptRecord && launched && output ? 'complete' : 'partial'
    const checks: CorrelatedCheck[] = []
    const reviews: CorrelatedReview[] = []
    const findingIds: string[] = []
    for (const record of group) {
      if (record.record === 'check') {
        const tested = checkDigest(record)
        checks.push({
          key: record.key,
          outcome: record.outcome,
          standing: standingFor(tested.digest, tested.git, head),
          testedDigest: tested.digest
        })
      } else if (record.record === 'review') {
        const tested = knownValue(record.commit)
        reviews.push({
          key: record.key,
          outcome: record.outcome,
          standing: standingFor(tested, tested !== null, head),
          testedDigest: tested
        })
      } else if (record.record === 'finding') {
        if (!findingIds.includes(record.findingId)) {
          findingIds.push(record.findingId)
        }
      }
    }
    attempts.push({
      stageId: first.stageId,
      memberKey: first.member.key,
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
      (left.attempt ?? Infinity) - (right.attempt ?? Infinity)
  )
  return { attempts, unreadableKeys }
}
