import type { ObjectiveAction } from './objective-actions'
import type {
  ObjectiveOwnershipReview,
  OwnershipAssessment,
  OwnershipDecision,
  OwnershipFinding,
  OwnershipTarget
} from './ownership-review-types'
import type { TraceSnapshotSummary } from '../fork-heimdall/tick-trace'

const TRACED_PATHS = 8
const TRACED_FINDINGS = 32

/** A decision reaches exactly as far as it was made: never to a new file, revision or reason. */
export function ownershipDecisionCovers(
  decision: OwnershipDecision,
  finding: OwnershipFinding
): boolean {
  const { mechanism } = finding
  return (
    decision.code === finding.code &&
    decision.behavior === finding.behavior &&
    decision.rationale === finding.rationale &&
    decision.subject === finding.subject &&
    decision.mechanism?.id === mechanism?.id &&
    decision.mechanism?.revision === mechanism?.revision &&
    finding.taskKeys.every((taskKey) => decision.taskKeys.includes(taskKey)) &&
    finding.paths.every((path) => decision.paths.includes(path))
  )
}

export function unsettledOwnershipFindings(
  assessment: Pick<OwnershipAssessment, 'findings'>,
  decisions: readonly OwnershipDecision[]
): OwnershipFinding[] {
  return assessment.findings.filter(
    (finding) =>
      finding.level !== 'note' &&
      !decisions.some((decision) => ownershipDecisionCovers(decision, finding))
  )
}

/** The assessment that has to be settled before this action may run. */
export function ownershipTargetForAction(
  action: ObjectiveAction,
  contentIdentity: string
): OwnershipTarget | null {
  switch (action.kind) {
    case 'activate-plan':
    case 'dispatch-node':
      return { kind: 'revision', id: action.revisionId }
    case 'apply-plan-patch':
      return { kind: 'patch', id: action.patchId }
    case 'record-landing':
      return { kind: 'diff', id: contentIdentity }
    default:
      return null
  }
}

export function ownershipAssessmentFor(
  review: Pick<ObjectiveOwnershipReview, 'targets'>,
  target: OwnershipTarget
): OwnershipAssessment | null {
  return (
    review.targets.find(
      (assessment) => assessment.target.kind === target.kind && assessment.target.id === target.id
    ) ?? null
  )
}

export type OwnershipReviewCounts = {
  /** Distinct objections raised, whatever became of them. */
  objections: number
  /** Objections someone accepted anyway: the check was wrong, or the duplicate was wanted. */
  overruled: number
  /** Objections a later plan no longer has. Each is a duplicate that was not built. */
  withdrawn: number
  questions: number
  checkMs: number
  /** From the first assessment that asked to the approval that settled it. */
  waitMs: number
}

function findingIdentity(finding: OwnershipFinding | OwnershipDecision): string {
  return JSON.stringify([
    finding.code,
    finding.behavior,
    finding.mechanism,
    finding.subject,
    finding.rationale
  ])
}

export function countOwnershipReview(
  review: Pick<ObjectiveOwnershipReview, 'history' | 'targets' | 'decisions'>
): OwnershipReviewCounts {
  const raised = new Map<string, { finding: OwnershipFinding; sinceMs: number }>()
  for (const assessment of review.history) {
    for (const finding of assessment.findings) {
      const key = findingIdentity(finding)
      if (finding.level !== 'note' && !raised.has(key)) {
        raised.set(key, { finding, sinceMs: assessment.firstAssessedAtMs })
      }
    }
  }
  const open = new Set(review.targets.flatMap(({ findings }) => findings.map(findingIdentity)))
  const decidedAt = new Map(
    review.decisions.map((decision) => [findingIdentity(decision), decision.decidedAtMs])
  )
  const objections = [...raised].filter(([, { finding }]) => finding.level === 'objection')
  // Findings settled by one approval waited together, so the wait counts once.
  const waits = new Map<number, number>()
  for (const [key, { sinceMs }] of raised) {
    const at = decidedAt.get(key)
    if (at !== undefined) {
      waits.set(at, Math.max(waits.get(at) ?? 0, at - sinceMs))
    }
  }
  return {
    objections: objections.length,
    overruled: objections.filter(([key]) => decidedAt.has(key)).length,
    withdrawn: objections.filter(([key]) => !decidedAt.has(key) && !open.has(key)).length,
    questions: raised.size - objections.length,
    checkMs: review.history.reduce((total, { checkMs }) => total + checkMs, 0),
    waitMs: [...waits.values()].reduce((total, wait) => total + wait, 0)
  }
}

export function summarizeOwnershipReview(
  review: ObjectiveOwnershipReview | undefined
): TraceSnapshotSummary {
  if (!review) {
    return {}
  }
  return {
    ownershipReview: {
      mode: review.mode,
      ...(review.problem === null ? {} : { problem: review.problem }),
      ...countOwnershipReview(review),
      targets: review.targets.map((assessment) => {
        const open = unsettledOwnershipFindings(assessment, review.decisions)
        return {
          ...assessment.target,
          source: assessment.source,
          basis: assessment.basis,
          references: assessment.references.slice(0, TRACED_FINDINGS),
          findings: assessment.findings.slice(0, TRACED_FINDINGS).map((finding) => ({
            code: finding.code,
            level: finding.level,
            settled: finding.level === 'note' ? null : !open.includes(finding),
            tasks: finding.taskKeys,
            mechanism: finding.mechanism?.id ?? null,
            detail: finding.detail,
            paths: finding.paths.slice(0, TRACED_PATHS)
          })),
          writers: assessment.mechanisms.flatMap(({ id, writers }) =>
            writers.map(({ path }) => `${id}: ${path}`)
          )
        }
      }),
      decisions: review.decisions.slice(-TRACED_FINDINGS).map((decision) => ({
        code: decision.code,
        mechanism: decision.mechanism,
        behavior: decision.behavior,
        approvalEventId: decision.approvalEventId,
        decidedAtMs: decision.decidedAtMs
      }))
    }
  }
}
