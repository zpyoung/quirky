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

function observedTime(record: unknown): number | null {
  const at =
    typeof record === 'object' &&
    record !== null &&
    'observedAt' in record &&
    typeof record.observedAt === 'string'
      ? Date.parse(record.observedAt)
      : Number.NaN
  return Number.isNaN(at) ? null : at
}

function isAboutCurrentInputs(record: unknown, expected: CheckExpectation): boolean {
  const { applicability, reasons } = assessCheckResult(
    // A stand-in time, so the bindings can be judged without the unreadable one.
    Object.assign({}, record, { observedAt: new Date(0).toISOString() }),
    expected
  )
  return (
    applicability === 'applies' ||
    applicability === 'not-certifying' ||
    reasons.some((reason) => reason === 'marked_stale' || reason.startsWith('status_'))
  )
}

/**
 * Judges each required check against the results any harness recorded. The newest result about the
 * current inputs wins, even one marked stale; a late arrival for other inputs can't replace it.
 * When the order can't be known, the result that does not certify wins.
 */
export function assessRequiredChecks(
  required: readonly CheckExpectation[],
  records: readonly unknown[]
): RequiredCheckAssessment[] {
  return required.map((expected) => {
    const assessed = records
      .filter((record) => isRecordFor(record, expected))
      .map((record) => ({
        record,
        at: observedTime(record),
        result: assessCheckResult(record, expected)
      }))
      .sort(
        (left, right) =>
          (right.at ?? 0) - (left.at ?? 0) ||
          Number(left.result.applicability === 'applies') -
            Number(right.result.applicability === 'applies')
      )
    let verdict = (
      assessed.find(
        ({ result }) => result.applicability !== 'stale' || result.reasons.includes('marked_stale')
      ) ?? assessed[0]
    )?.result ?? { applicability: 'unavailable' as const, reasons: ['missing_result'] }
    if (verdict.applicability === 'applies') {
      const unordered = assessed.find(
        ({ record, at }) => at === null && isAboutCurrentInputs(record, expected)
      )
      verdict = unordered?.result ?? verdict
    }
    return { checkId: expected.checkId, member: expected.member, ...verdict }
  })
}
