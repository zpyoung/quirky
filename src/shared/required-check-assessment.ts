import {
  assessCheckResult,
  type CheckApplicability,
  type CheckExpectation
} from '../packages/plugin-sdk/check-results'

export type RequiredCheckAssessment = CheckApplicability &
  Pick<CheckExpectation, 'checkId' | 'member'>

function isRecordFor(record: unknown, expected: CheckExpectation): boolean {
  if (typeof record !== 'object' || record === null) {
    return false
  }
  if (!('checkId' in record) || !('member' in record) || record.checkId !== expected.checkId) {
    return false
  }
  const member = record.member
  return (
    typeof member === 'object' &&
    member !== null &&
    'key' in member &&
    'host' in member &&
    member.key === expected.member.key &&
    member.host === expected.member.host
  )
}

function observedTime(record: unknown): number {
  const at =
    typeof record === 'object' &&
    record !== null &&
    'observedAt' in record &&
    typeof record.observedAt === 'string'
      ? Date.parse(record.observedAt)
      : Number.NaN
  return Number.isNaN(at) ? 0 : at
}

/**
 * Judges each required check against the results any harness recorded. The newest result about the
 * current inputs wins, even one marked stale; a late arrival for other inputs can't replace it.
 */
export function assessRequiredChecks(
  required: readonly CheckExpectation[],
  records: readonly unknown[]
): RequiredCheckAssessment[] {
  return required.map((expected) => {
    const assessed = records
      .filter((record) => isRecordFor(record, expected))
      .sort((left, right) => observedTime(right) - observedTime(left))
      .map((record) => assessCheckResult(record, expected))
    const verdict = assessed.find(
      (entry) => entry.applicability !== 'stale' || entry.reasons.includes('marked_stale')
    ) ??
      assessed[0] ?? { applicability: 'unavailable' as const, reasons: ['missing_result'] }
    return { checkId: expected.checkId, member: expected.member, ...verdict }
  })
}
