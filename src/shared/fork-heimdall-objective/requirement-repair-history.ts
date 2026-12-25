import { z } from 'zod'
import { OBJECTIVE_PLAN_MAX_TASKS, TaskKeySchema } from './plan-schema'
import { REQUIREMENTS_MAX, RequirementIdSchema } from './requirement-id'

/** Corrections one requirement gets without anyone being asked, however the tree or plan changes. */
export const REQUIREMENT_REPAIR_ALLOWANCE = 1
/** Repairs that may be asked for before one is applied. */
const REQUIREMENT_REPAIR_OPEN_CAP = 2
export const REQUIREMENT_REPAIRS_SHOWN_MAX = 8
const REPAIR_SUMMARY_MAX_LENGTH = 4_000

const TaskKeysSchema = z.array(TaskKeySchema).max(OBJECTIVE_PLAN_MAX_TASKS)

export const RequirementRepairAuthoritySchema = z.enum(['allowance', 'approval', 'owner'])
export type RequirementRepairAuthority = z.infer<typeof RequirementRepairAuthoritySchema>

export const RequirementRepairHistorySchema = z
  .object({
    appliedCount: z.number().int().nonnegative(),
    /** The newest applied corrections, oldest first. */
    applied: z
      .array(
        z
          .object({
            patchId: z.string().min(1),
            taskKeys: TaskKeysSchema,
            authority: RequirementRepairAuthoritySchema,
            findingId: z.string().min(1),
            atMs: z.number().int().nonnegative()
          })
          .strict()
      )
      .max(REQUIREMENT_REPAIRS_SHOWN_MAX),
    /** Repairs asked for since the last one that was applied. */
    openCount: z.number().int().nonnegative(),
    /** Who allowed the open repair to go past the allowance. */
    openAuthority: RequirementRepairAuthoritySchema.exclude(['allowance']).nullable()
  })
  .strict()
export type RequirementRepairHistory = z.infer<typeof RequirementRepairHistorySchema>

/** What a person sees before allowing a correction that the run may not start by itself. */
export const RequirementRepairDecisionSchema = z
  .object({
    unmetRequirementIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX),
    attemptedTaskKeys: TaskKeysSchema,
    summary: z.string().trim().min(1).max(REPAIR_SUMMARY_MAX_LENGTH)
  })
  .strict()
export type RequirementRepairDecision = z.infer<typeof RequirementRepairDecisionSchema>

export function requirementRepairNeedsDecision(
  history: RequirementRepairHistory | undefined
): boolean {
  return (
    history !== undefined &&
    (history.openCount >= REQUIREMENT_REPAIR_OPEN_CAP ||
      (history.appliedCount >= REQUIREMENT_REPAIR_ALLOWANCE && history.openAuthority === null))
  )
}

export function requirementRepairSummary(lines: readonly string[]): string {
  const text = lines.join('\n')
  return text.length > REPAIR_SUMMARY_MAX_LENGTH
    ? `${text.slice(0, REPAIR_SUMMARY_MAX_LENGTH - 1)}…`
    : text
}
