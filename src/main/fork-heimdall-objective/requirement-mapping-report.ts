import type { ObjectiveEnrollmentPayload } from '../../shared/fork-heimdall-objective/contract-types'
import {
  objectiveDraftReviewRound,
  objectivePatchReviewRound
} from '../../shared/fork-heimdall-objective/decide-plan-review'
import { objectiveAttempts } from '../../shared/fork-heimdall-objective/decision-context'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import {
  evaluateRequirementCoverage,
  resolveRequirementMappings
} from '../../shared/fork-heimdall-objective/requirement-coverage'
import {
  RequirementMappingReportSchema,
  type RequirementMapping,
  type RequirementRevision
} from '../../shared/fork-heimdall-objective/requirement-contract'
import type { WatcherLedger } from '../../shared/fork-heimdall/ledger-types'
import type { ObjectiveStore } from './objective-store'
import type { IngestedRequirementCoverage } from './objective-store-requirements'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The plan itself keeps its strict v1 shape, so the declared mapping is read beside it. */
export function separateRequirementMapping(input: unknown): { plan: unknown; mapping: unknown } {
  if (!isRecord(input)) {
    return { plan: input, mapping: undefined }
  }
  const { requirements: mapping, ...plan } = input
  return { plan, mapping }
}

/** Null when this run does not track requirements, or this host cannot. */
export function trackedRequirements(
  objectiveStore: ObjectiveStore,
  watcherId: string,
  contract: ObjectiveEnrollmentPayload
): RequirementRevision | null {
  return contract.requirements && objectiveStore.requirements.unsupportedReason(contract) === null
    ? objectiveStore.requirements.approved(watcherId)
    : null
}

export function declaresRequirementMapping(mapping: unknown): boolean {
  const parsed = RequirementMappingReportSchema.safeParse(mapping)
  return parsed.success && parsed.data.mappings.length > 0
}

/** Throws with a message a planner can act on. A missing mapping reads as mapping nothing. */
export function readDeclaredRequirementMappings(args: {
  objectiveStore: ObjectiveStore
  watcherId: string
  mapping: unknown
  plan: readonly ObjectivePlanTask[]
}): RequirementMapping[] {
  if (args.mapping === undefined) {
    return []
  }
  const parsed = RequirementMappingReportSchema.safeParse(args.mapping)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    throw new Error(`requirements${issue ? `.${issue.path.join('.')}: ${issue.message}` : ''}`)
  }
  return resolveRequirementMappings(
    parsed.data,
    args.objectiveStore.requirements.approved(args.watcherId, parsed.data.approvedRevision),
    args.plan
  )
}

/**
 * What to store beside an ingested plan or repair. An enforced plan that owes a required ID gets the
 * host's own `revise`, which spends the same review rounds a reviewer's would.
 */
export function ingestedRequirementCoverage(args: {
  approved: RequirementRevision
  contract: ObjectiveEnrollmentPayload
  declared: readonly RequirementMapping[]
  /** Every mapping the resulting plan would have, including those an untouched task keeps. */
  resulting: readonly RequirementMapping[]
  world: ObjectiveWorld
  ledger: WatcherLedger
  target:
    | { kind: 'revision'; number: number }
    | { kind: 'patch'; revisionId: string; repairOrdinal: number }
}): IngestedRequirementCoverage {
  const { approved, target } = args
  const { uncoveredIds, outdatedIds } = evaluateRequirementCoverage(
    approved.requirements,
    args.resulting
  )
  if (args.contract.requirements?.mode !== 'enforced' || uncoveredIds.length === 0) {
    return { mappings: args.declared }
  }
  const round =
    target.kind === 'revision'
      ? objectiveDraftReviewRound(args.world, target)
      : objectivePatchReviewRound(args.world, args.ledger, objectiveAttempts(args.ledger), target)
  return {
    mappings: args.declared,
    rejection: {
      round,
      report: {
        verdict: 'revise',
        assumptions: [],
        findings: uncoveredIds.map((id) => ({
          taskKey: null,
          severity: 'blocking',
          body: outdatedIds.includes(id)
            ? `${id} was reworded after a task was mapped to it. Map it again, or add a task for the new wording.`
            : `No task is mapped to required ${id}.`
        })),
        summary: `Requirement revision ${approved.revision} is not fully planned: ${uncoveredIds.join(', ')}. This is a host check, not a reviewer's verdict.`
      }
    }
  }
}
