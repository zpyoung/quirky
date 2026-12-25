import type { ObjectivePlanTask } from '../../shared/fork-heimdall-objective/plan-schema'
import { resolveRequirementMappings } from '../../shared/fork-heimdall-objective/requirement-coverage'
import { objectiveResultDigest } from '../fork-heimdall-objective/execution-context'
import {
  requirementMapping,
  type createRequirementTrackingHost
} from '../fork-heimdall-objective/requirement-tracking-test-host'

type Objective = Pick<
  Awaited<ReturnType<typeof createRequirementTrackingHost>>,
  'objectiveStore' | 'watcherId'
>
type RequirementsOfTasks = Record<string, string[]>

/** Which approved requirements each task of a plan carries out. */
export function mappingsOf(
  { objectiveStore, watcherId }: Objective,
  plan: ObjectivePlanTask[],
  tasks: RequirementsOfTasks
) {
  const approved = objectiveStore.requirements.approved(watcherId)!
  return resolveRequirementMappings(requirementMapping(approved.revision, tasks), approved, plan)
}

/** Makes this plan the active one of an objective, as the owner's approval of it does. */
export function activatePlan(
  objective: Objective,
  {
    revisionNumber,
    plan,
    tasks,
    atMs
  }: {
    revisionNumber: number
    plan: ObjectivePlanTask[]
    tasks: RequirementsOfTasks
    atMs: number
  }
): string {
  const { objectiveStore, watcherId } = objective
  const digest = objectiveResultDigest(plan)
  const { revisionId } = objectiveStore.ingestPlan(
    {
      watcherId,
      revisionNumber,
      dispatchId: `planner-${revisionNumber}`,
      report: { plan },
      digest,
      createdAtMs: atMs
    },
    { mappings: mappingsOf(objective, plan, tasks) }
  )
  objectiveStore.activatePlan({ watcherId, revisionId, digest, approvedAtMs: atMs })
  return revisionId
}
