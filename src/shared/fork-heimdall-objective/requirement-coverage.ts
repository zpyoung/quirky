import type { ObjectivePlanTask } from './plan-schema'
import type {
  ObjectiveRequirement,
  RequirementCoverageState,
  RequirementMapping,
  RequirementMappingReport,
  RequirementRevision
} from './requirement-contract'

export type RequirementCoverage = {
  complete: boolean
  uncoveredIds: string[]
  outdatedIds: string[]
  requirements: ReadonlyMap<string, { state: RequirementCoverageState; taskKeys: string[] }>
}

export class RequirementMappingError extends Error {}

function mappingSlot(taskKey: string, criterionIndex: number | null): string {
  return `${taskKey}\0${criterionIndex ?? ''}`
}

/**
 * Turns a declared mapping into the stored form, naming the exact text each requirement had in the
 * approved revision the author worked from. An unknown name is refused rather than dropped.
 */
export function resolveRequirementMappings(
  report: RequirementMappingReport,
  approved: RequirementRevision | null,
  plan: readonly ObjectivePlanTask[]
): RequirementMapping[] {
  if (approved?.revision !== report.approvedRevision) {
    throw new RequirementMappingError(
      `requirements.approvedRevision ${report.approvedRevision} was never approved`
    )
  }
  const tasks = new Map(plan.map((task) => [task.taskKey, task]))
  const digests = new Map(approved.requirements.map(({ id, digest }) => [id, digest]))
  const slots = new Set<string>()
  return report.mappings.map(({ taskKey, criterionIndex = null, requirementIds }) => {
    const task = tasks.get(taskKey)
    if (!task) {
      throw new RequirementMappingError(`requirements.mappings names unknown task ${taskKey}`)
    }
    if (criterionIndex !== null && criterionIndex >= task.criteria.length) {
      throw new RequirementMappingError(
        `requirements.mappings names criterion ${criterionIndex} of ${taskKey}, which has ${task.criteria.length}`
      )
    }
    const slot = mappingSlot(taskKey, criterionIndex)
    if (slots.has(slot) || new Set(requirementIds).size !== requirementIds.length) {
      throw new RequirementMappingError(`requirements.mappings repeats an entry for ${taskKey}`)
    }
    slots.add(slot)
    return {
      taskKey,
      criterionIndex,
      requirements: requirementIds.map((id) => {
        const digest = digests.get(id)
        if (digest === undefined) {
          throw new RequirementMappingError(
            `requirements.mappings names unknown requirement ${id} in revision ${report.approvedRevision}`
          )
        }
        return { id, digest }
      })
    }
  })
}

function sameCriterion(
  previous: ObjectivePlanTask,
  next: ObjectivePlanTask,
  index: number
): boolean {
  const left = previous.criteria[index]
  const right = next.criteria[index]
  return (
    left !== undefined &&
    right !== undefined &&
    left.body === right.body &&
    left.checkCommand === right.checkCommand
  )
}

function mappingSurvives(
  mapping: RequirementMapping,
  previous: ObjectivePlanTask,
  next: ObjectivePlanTask
): boolean {
  if (mapping.criterionIndex !== null) {
    return sameCriterion(previous, next, mapping.criterionIndex)
  }
  return (
    previous.title === next.title &&
    previous.spec === next.spec &&
    previous.criteria.length === next.criteria.length &&
    previous.criteria.every((_, index) => sameCriterion(previous, next, index))
  )
}

/** A redeclared task takes its new mapping; any other keeps the parts whose wording did not change. */
export function carryRequirementMappings(args: {
  previousPlan: readonly ObjectivePlanTask[]
  nextPlan: readonly ObjectivePlanTask[]
  previous: readonly RequirementMapping[]
  declared: readonly RequirementMapping[]
}): RequirementMapping[] {
  const redeclared = new Set(args.declared.map((mapping) => mapping.taskKey))
  const previousTasks = new Map(args.previousPlan.map((task) => [task.taskKey, task]))
  const nextTasks = new Map(args.nextPlan.map((task) => [task.taskKey, task]))
  const carried = args.previous.filter((mapping) => {
    const previous = previousTasks.get(mapping.taskKey)
    const next = nextTasks.get(mapping.taskKey)
    return (
      !redeclared.has(mapping.taskKey) &&
      previous !== undefined &&
      next !== undefined &&
      mappingSurvives(mapping, previous, next)
    )
  })
  return [...carried, ...args.declared.filter((mapping) => nextTasks.has(mapping.taskKey))]
}

export function evaluateRequirementCoverage(
  approved: readonly ObjectiveRequirement[],
  mappings: readonly RequirementMapping[]
): RequirementCoverage {
  const requirements = new Map(
    approved.map((requirement) => {
      const named = mappings.flatMap((mapping) =>
        mapping.requirements
          .filter((candidate) => candidate.id === requirement.id)
          .map((candidate) => ({ ...candidate, taskKey: mapping.taskKey }))
      )
      const current = named.filter((candidate) => candidate.digest === requirement.digest)
      const state: RequirementCoverageState =
        current.length > 0 ? 'planned' : named.length > 0 ? 'outdated' : 'uncovered'
      const taskKeys = [
        ...new Set((state === 'planned' ? current : named).map(({ taskKey }) => taskKey))
      ]
      return [requirement.id, { state, taskKeys }] as const
    })
  )
  const missing = approved.filter(
    ({ id, required }) => required && requirements.get(id)?.state !== 'planned'
  )
  return {
    complete: missing.length === 0,
    uncoveredIds: missing.map(({ id }) => id),
    outdatedIds: approved
      .filter(({ id }) => requirements.get(id)?.state === 'outdated')
      .map(({ id }) => id),
    requirements
  }
}
