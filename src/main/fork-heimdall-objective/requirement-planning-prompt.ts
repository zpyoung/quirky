import type { ObjectiveRequirementsMode } from '../../shared/fork-heimdall-objective/contract-types'
import {
  REQUIREMENT_CONTRACT_VERSION,
  type RequirementRevision
} from '../../shared/fork-heimdall-objective/requirement-contract'

/** Keeps a full scope well inside the worker-start limit. */
const PROMPT_REQUIREMENT_TEXT_MAX_CHARS = 2_000

export type RequirementPlanningContext = {
  approved: RequirementRevision
  mode: ObjectiveRequirementsMode
  /** Required IDs the current plan does not cover, when this is a replan. */
  owedIds: readonly string[]
}

export function promptRequirementText(text: string, objectiveId: string): string {
  return text.length > PROMPT_REQUIREMENT_TEXT_MAX_CHARS
    ? `${text.slice(0, PROMPT_REQUIREMENT_TEXT_MAX_CHARS)}… [cut; read the rest with: quirky heimdall requirements ${objectiveId}]`
    : text
}

export function requirementPlanningSections({
  approved,
  owedIds
}: RequirementPlanningContext): string[] {
  const requirements = approved.requirements.map(({ id, kind, required, text, verification }) => ({
    id,
    kind,
    required,
    text: promptRequirementText(text, approved.objectiveId),
    ...(verification === null ? {} : { verification })
  }))
  return [
    `APPROVED REQUIREMENTS JSON (revision ${approved.revision}):\n${JSON.stringify(requirements)}`,
    ...(owedIds.length > 0 ? [`REQUIREMENTS WITHOUT A TASK: ${owedIds.join(', ')}`] : [])
  ]
}

export function requirementMappingContract(
  { approved, mode }: RequirementPlanningContext,
  plannerMode: 'full' | 'repair' | undefined
): string {
  return [
    `Also add one top-level key: "requirements":{"version":${REQUIREMENT_CONTRACT_VERSION},"approvedRevision":${approved.revision},"mappings":[{"taskKey","criterionIndex"?,"requirementIds":["R1",...]},...]}.`,
    'Map each task, and each criterion that proves a requirement, to the approved requirement IDs it serves. Use only IDs listed above; never invent, rename or reuse one, and never map a task to a requirement it does not serve just to complete the list.',
    'For a "preserve" requirement, map the criterion that shows the existing behaviour still holds.',
    ...(mode === 'enforced'
      ? [
          'Every required ID needs at least one task. A plan that leaves one out is returned for correction. If one cannot be planned, leave it unmapped and say why in an assumption.'
        ]
      : []),
    ...(plannerMode === 'repair'
      ? [
          'Unnamed tasks keep their mappings. You may map a frozen task that already does the work; that leaves the task itself unchanged, and upsertTasks and dropTaskKeys may then both be empty.'
        ]
      : [])
  ].join('\n')
}
