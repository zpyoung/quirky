import { z } from 'zod'
import { isTuiAgent } from '../tui-agent-config'
import { LoopRubricArtifactSchema } from './loop-rubric'

/** The agent the person chose. It lives on the loop itself, so no pool member can take its id. */
export const MAIN_MEMBER_ID = 'main'
export const DEFAULT_MAX_AGENT_CHANGES = 4
export const AGENT_POOL_MAX = 5

const LoopAgentBindingSchema = z
  .object({
    agent: z.string().refine(isTuiAgent, { message: 'Unknown agent' }),
    /** Absent means the agent's default. */
    model: z.string().min(1).max(200).optional(),
    effort: z.string().min(1).max(40).optional(),
    permissionMode: z.string().min(1).max(40).optional()
  })
  .strict()
export type LoopAgentBinding = z.infer<typeof LoopAgentBindingSchema>

const LoopPoolMemberSchema = LoopAgentBindingSchema.extend({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, {
      message: 'Use up to 32 lowercase letters, digits and hyphens'
    })
    .refine((id) => id !== MAIN_MEMBER_ID, {
      message: '"main" already names the loop\'s own agent'
    })
}).strict()

/** Members and artifacts are referred to by id alone. */
function hasUniqueIds(entries: readonly { id: string }[]): boolean {
  return new Set(entries.map(({ id }) => id)).size === entries.length
}

const LoopCriticSchema = z
  .object({
    agent: z.string().refine(isTuiAgent, { message: 'Unknown agent' }),
    model: z.string().min(1).max(200),
    artifacts: z
      .array(LoopRubricArtifactSchema)
      .min(1)
      .max(8)
      .refine(hasUniqueIds, { message: 'Artifact IDs must be unique' }),
    maxRounds: z.number().int().min(1).max(10)
  })
  .strict()
export type LoopCritic = z.infer<typeof LoopCriticSchema>

/** What to do at the moment a loop would pause because progress stalled. */
export const LoopExplorationSchema = z.enum(['keep-going', 'new-approach', 'other-agents'])

/** Drop the session, keep the session and ask for something else, or change who works. */
export const LoopAgentStepSchema = z.enum(['reset', 'new-approach', 'rotate'])
export type LoopAgentStep = z.infer<typeof LoopAgentStepSchema>

/** Who may work on an adaptive loop besides its own agent, when, and who reviews the work. */
export const LoopAgentPlanSchema = z
  .object({
    version: z.literal(1),
    exploration: LoopExplorationSchema,
    pool: z
      .array(LoopPoolMemberSchema)
      .max(AGENT_POOL_MAX)
      .refine(hasUniqueIds, { message: 'Agent IDs must be unique' })
      .default([]),
    /** A fixed rotation, in iterations. It changes who works, not when the loop pauses. */
    rotateEvery: z.number().int().min(1).max(100).optional(),
    /** Every reset, new approach and rotation over the loop's whole life. Resuming adds none. */
    maxChanges: z.number().int().min(1).max(50),
    critic: LoopCriticSchema.optional()
  })
  .strict()
export type LoopAgentPlan = z.infer<typeof LoopAgentPlanSchema>

export const AGENT_PLAN_NEEDS_ADAPTIVE =
  'Exploration, other agents and a critic need an Adaptive loop.'

/** Whether the plan ever hands the work to its pool: once progress stalls, or by turns. */
export function usesPool({
  exploration,
  rotateEvery
}: Pick<LoopAgentPlan, 'exploration' | 'rotateEvery'>): boolean {
  return exploration === 'other-agents' || rotateEvery !== undefined
}

/** Whether the plan can hand the work to an agent the person didn't start the loop with. */
export function rotatesAgents(
  plan: Pick<LoopAgentPlan, 'exploration' | 'pool' | 'rotateEvery'>
): boolean {
  return usesPool(plan) || plan.pool.length > 0
}
