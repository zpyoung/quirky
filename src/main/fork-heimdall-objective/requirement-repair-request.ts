import { confirmedRequirementGaps } from '../../shared/fork-heimdall-objective/decide-requirement-repair'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import type { DispatchPlannerAction } from '../../shared/fork-heimdall-objective/objective-actions'
import type { PlannerRepairReport } from '../../shared/fork-heimdall-objective/plan-repair-schema'
import type { RequirementMapping } from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  requirementRepairNeedsDecision,
  type RequirementRepairAuthority
} from '../../shared/fork-heimdall-objective/requirement-repair-history'
import type { RequirementVerificationEntry } from '../../shared/fork-heimdall-objective/requirement-verification'
import type { ObjectiveStore } from './objective-store'
import type { RequirementRepairTarget } from './objective-store-requirement-repairs'

export type RequirementRepairContext = {
  approvedRevision: number
  gaps: readonly RequirementVerificationEntry[]
}

/** Null when nobody allowed this planner to correct the requirement again. */
function repairAuthority(
  action: DispatchPlannerAction,
  { repairs }: RequirementVerificationEntry
): RequirementRepairAuthority | null {
  if (action.reason === 'owner-directed') {
    return 'owner'
  }
  if (action.approvalRequired === true) {
    return 'approval'
  }
  return requirementRepairNeedsDecision(repairs) ? null : (repairs?.openAuthority ?? 'allowance')
}

/**
 * Records which confirmed gaps this repair may correct, then returns them for the prompt. Null when
 * there are none, which leaves the repair as it always was.
 */
export function prepareRequirementRepair(args: {
  action: DispatchPlannerAction
  watcherId: string
  world: ObjectiveWorld
  objectiveStore: ObjectiveStore
}): RequirementRepairContext | null {
  const { action, world } = args
  const { repairRevisionId, repairOrdinal } = action
  const approvedRevision = world.requirements?.approvedRevision
  if (!approvedRevision || repairRevisionId === undefined || repairOrdinal === undefined) {
    return null
  }
  const claims = confirmedRequirementGaps(world).flatMap((gap) => {
    const authority = repairAuthority(action, gap)
    return authority === null ? [] : [{ gap, authority }]
  })
  if (claims.length === 0) {
    return null
  }
  args.objectiveStore.requirementRepairs.claim({
    watcherId: args.watcherId,
    planRevisionId: repairRevisionId,
    repairOrdinal,
    approvedRevision,
    claims,
    claimedAtMs: Date.now()
  })
  return { approvedRevision, gaps: claims.map(({ gap }) => gap) }
}

/** Throws with a message a planner can act on: mapping finished work again corrects nothing. */
export function assertRequirementRepair(
  objectiveStore: ObjectiveStore,
  target: RequirementRepairTarget,
  report: PlannerRepairReport,
  mappings: readonly RequirementMapping[]
): void {
  const taskKeys = new Set(report.repair.upsertTasks.map(({ taskKey }) => taskKey))
  const unaddressed = objectiveStore.requirementRepairs
    .claimed(target)
    .filter(
      (id) =>
        !mappings.some(
          ({ taskKey, requirements }) =>
            taskKeys.has(taskKey) && requirements.some((requirement) => requirement.id === id)
        )
    )
  if (unaddressed.length > 0) {
    throw new Error(
      `requirements: ${unaddressed.join(', ')} was found unmet, so map it to a corrective task in upsertTasks.`
    )
  }
}
