import {
  type RequirementVerdict,
  type RequirementVerificationEntry,
  type RequirementVerificationState,
  unverifiedRequirementEntry
} from '../../shared/fork-heimdall-objective/requirement-verification'
import type {
  ObjectiveRequirement,
  ObjectiveRequirementState,
  RequirementRevision
} from '../../shared/fork-heimdall-objective/requirement-contract'
import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { assessRequiredChecks } from '../../shared/required-check-assessment'
import { assessCheckResult, type CheckInput } from '../../packages/plugin-sdk/check-results'
import type { ObjectiveWorkspaceTarget } from './content-identity'
import { objectiveResultDigest } from './execution-context'
import type { ObjectiveStore } from './objective-store'
import { requirementRepairKey } from './objective-store-requirement-repairs'
import {
  requirementEvidenceId,
  type RequirementVerdictRecord
} from './objective-store-requirement-verification'
import {
  observeRequirementTree,
  requirementCheckContext,
  requirementCheckExpectation,
  requirementInputDigest,
  type RequirementCheckBinding,
  type RequirementCheckContext,
  type RequirementTree
} from './requirement-check-inputs'
import { trackedRequirements } from './requirement-mapping-report'

function currentVerdict(
  applicability: RequirementVerificationEntry['applicability'],
  reasons: readonly string[]
): RequirementVerdict {
  if (applicability === 'applies') {
    return 'met'
  }
  if (applicability === 'not-certifying') {
    return reasons.includes('requirement_partial')
      ? 'partial'
      : reasons.includes('requirement_missing')
        ? 'missing'
        : 'unverified'
  }
  return 'unverified'
}

function assessRequirement(
  requirement: ObjectiveRequirement,
  records: readonly RequirementVerdictRecord[],
  binding: RequirementCheckBinding,
  context: RequirementCheckContext,
  tree: RequirementTree | null,
  repairs: RequirementVerificationEntry['repairs']
): RequirementVerificationEntry {
  // the newest on-time review decides which files count, so a narrower old pass cannot outlive it
  const latest = records.find(({ late }) => !late) ?? records[0]
  if (!latest) {
    return unverifiedRequirementEntry(requirement, repairs)
  }
  const input: CheckInput = tree
    ? { kind: 'folder-manifest', manifest: requirementInputDigest(tree, latest.scope) }
    : { kind: 'unavailable', reason: 'workspace_unreadable' }
  const expected = requirementCheckExpectation(requirement.id, binding, context, input)
  const [{ applicability, reasons }] = assessRequiredChecks(
    [expected],
    records.map(({ result }) => result)
  )
  const deciding =
    records.find(({ result }) => assessCheckResult(result, expected).applicability !== 'stale') ??
    latest
  const verdict = currentVerdict(applicability, reasons)
  const inputDigest = input.kind === 'folder-manifest' ? input.manifest : null
  return {
    id: requirement.id,
    digest: requirement.digest,
    required: requirement.required,
    verdict,
    recorded: deciding.verdict,
    applicability,
    reasons,
    reason: deciding.reason,
    evidence: deciding.evidence,
    evidenceId: requirementEvidenceId(deciding),
    findingId:
      verdict === 'partial' || verdict === 'missing'
        ? objectiveResultDigest([deciding.attemptFingerprint, requirement.id, inputDigest])
        : null,
    cause: deciding.cause,
    inputDigest,
    verifiedAtMs: deciding.observedAtMs,
    ...(repairs ? { repairs } : {})
  }
}

/** Compares every recorded result with the workspace as it is now. Undefined when nothing is tracked. */
export async function assessRequirementVerification(args: {
  objectiveStore: ObjectiveStore
  enrollment: WatcherEnrollment
  contract: ObjectiveEnrollmentPayload
  /** Null when the workspace cannot be resolved, which proves nothing either way. */
  target: ObjectiveWorkspaceTarget | null
  planRevisionId: string | null
  atMs: number
}): Promise<RequirementVerificationState | undefined> {
  const { objectiveStore, enrollment, contract } = args
  const approved = trackedRequirements(objectiveStore, enrollment.watcherId, contract)
  if (!approved) {
    return undefined
  }
  const records = objectiveStore.requirementVerification.verdicts(enrollment.watcherId)
  // an unreadable workspace proves nothing either way, so every result reads as unavailable
  const tree =
    records.length === 0 || !args.target
      ? null
      : await observeRequirementTree(args.target).catch(() => null)
  return {
    version: 1,
    approvedRevision: approved.revision,
    asOfMs: args.atMs,
    requirements: assessRequirements(approved, records, tree, args)
  }
}

/** The requirement part of a run's world, remembered for readers that cannot look at the workspace. */
export async function readRequirementState(
  args: Parameters<typeof assessRequirementVerification>[0]
): Promise<ObjectiveRequirementState | undefined> {
  const { requirements, requirementVerification } = args.objectiveStore
  const { watcherId } = args.enrollment
  const state = requirements.state(watcherId, args.contract)
  const verification = await assessRequirementVerification(args)
  if (!state || !verification) {
    return state
  }
  requirementVerification.saveState(watcherId, verification)
  return { ...state, verification }
}

/** Judges by the files it is given, which the caller must have read before the records. */
export function assessRequirements(
  approved: RequirementRevision,
  records: readonly RequirementVerdictRecord[],
  tree: RequirementTree | null,
  args: Pick<
    Parameters<typeof assessRequirementVerification>[0],
    'objectiveStore' | 'enrollment' | 'contract' | 'planRevisionId'
  >
): RequirementVerificationEntry[] {
  const bindings = args.objectiveStore.requirements.checkBindings(approved, args.planRevisionId)
  const context = requirementCheckContext(args.enrollment, args.contract)
  const repairs = args.objectiveStore.requirementRepairs.histories(args.enrollment.watcherId)
  return approved.requirements.map((requirement) =>
    assessRequirement(
      requirement,
      records.filter(({ requirementId }) => requirementId === requirement.id),
      bindings.get(requirement.id)!,
      context,
      tree,
      repairs.get(requirementRepairKey(requirement))
    )
  )
}
