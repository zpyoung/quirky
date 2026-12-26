import { z } from 'zod'
import type { TuiAgent } from '../tui-agent'
import type { PoolMemberEligibility } from './loop-agent-eligibility'
import { LoopAgentStepSchema, LoopExplorationSchema, type LoopAgentPlan } from './loop-agent-plan'
import type { LoopAttempt } from './loop-attempt'
import type { LoopAttemptSignal } from './loop-attempt-signals'
import type { UnsupportedObjection } from './loop-critic-answer'
import type { LoopFinding } from './loop-finding'
import type { LoopStrategySkip } from './loop-strategy-decision'
import type { WindowChange } from './loop-stall-window'

const CountSchema = z.number().int().nonnegative()
const PauseDetailSchema = z.enum(['changes-used-up', 'approaches-tried', 'no-eligible-agent'])

const LoopNextStepSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.enum(['scheduled', 'if-stalled']),
      step: LoopAgentStepSchema,
      to: z.string(),
      afterIterations: CountSchema
    })
    .strict(),
  /** Nothing is left to try, so the loop will pause. */
  z
    .object({
      kind: z.literal('pause'),
      cause: z.enum(['scheduled', 'if-stalled']),
      detail: PauseDetailSchema,
      afterIterations: CountSchema
    })
    .strict(),
  /** A fixed rotation has stopped; the agent that works now goes on. */
  z
    .object({
      kind: z.literal('rotation-ended'),
      reason: z.enum(['changes-used-up', 'reset-limit'])
    })
    .strict(),
  /** The critic reviews the work once the checks pass. */
  z.object({ kind: z.literal('review') }).strict()
])
export type LoopNextStep = z.infer<typeof LoopNextStepSchema>

/** What every client sees of a loop with an agent plan. */
export const LoopAgentsSummarySchema = z
  .object({
    level: LoopExplorationSchema,
    /** Who works now, as requested: a terminal agent doesn't say which model it runs. */
    builder: z
      .object({
        member: z.string(),
        agent: z.string(),
        model: z.string().nullable(),
        isMain: z.boolean(),
        /** The first iteration it worked on; null before that. */
        sinceIteration: CountSchema.nullable()
      })
      .strict(),
    changesUsed: CountSchema,
    maxChanges: CountSchema,
    changing: z
      .object({
        step: LoopAgentStepSchema,
        to: z.string(),
        waitingFor: z.enum(['start', 'person', 'old-agent'])
      })
      .strict()
      .nullable(),
    next: LoopNextStepSchema.nullable(),
    lastChange: z
      .object({
        step: LoopAgentStepSchema,
        from: z.string(),
        to: z.string(),
        trigger: z.enum(['stalled', 'low-value', 'scheduled', 'settings']),
        at: CountSchema
      })
      .strict()
      .nullable(),
    openFindings: CountSchema
  })
  .strict()
export type LoopAgentsSummary = z.infer<typeof LoopAgentsSummarySchema>

export type LoopAgentMemberView = {
  id: string
  agent: TuiAgent
  model: string | null
  effort: string | null
  permission: string | null
  eligibility: PoolMemberEligibility
}

export type LoopAgentSessionView = Omit<LoopAgentMemberView, 'id' | 'eligibility'> & {
  seq: number
  member: string
  state: 'starting' | 'active' | 'releasing' | 'released' | 'failed' | 'lost'
  /** Why it failed, or how the host knows it ended. */
  detail: string | null
  startedAt: number
  endedAt: number | null
}

export type LoopAgentChangeOutcome = 'improved' | 'none-yet' | 'no-improvement' | 'not-measured'

export type LoopAgentChangeView = {
  seq: number
  step: WindowChange['step']
  from: string
  to: string
  trigger: {
    kind: WindowChange['trigger']
    /** The attempts it rests on. */
    attempts: Pick<LoopAttempt, 'n' | 'attempt'>[]
    /** Seen at the time. They caused nothing. */
    signals: LoopAttemptSignal[]
  }
  skipped: LoopStrategySkip[]
  state:
    | 'launching'
    | 'launched'
    | 'releasing'
    | 'blocked'
    | 'done'
    | 'failed'
    | 'abandoned'
    | 'skipped'
  detail: string | null
  /** Null unless it is done. */
  outcome: LoopAgentChangeOutcome | null
  afterIteration: number
  at: number
  endedAt: number | null
}

export type LoopCriticReviewView = {
  review: number
  n: number
  attempt: number
  result: 'clear' | 'objected' | 'unknown'
  reason: string | null
  /** The model it asked for, and the one the CLI said it used. Names can be aliases of each other. */
  critic: { agent: TuiAgent; model: string; reportedModel: string | null }
  unsupported: UnsupportedObjection[]
  at: number
}

/** The answer to `loops:agents`. */
export type LoopAgentsReport = {
  plan: LoopAgentPlan
  summary: LoopAgentsSummary
  members: LoopAgentMemberView[]
  sessions: LoopAgentSessionView[]
  changes: LoopAgentChangeView[]
  reviews: LoopCriticReviewView[]
  findings: LoopFinding[]
}
