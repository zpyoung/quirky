import { z } from 'zod'
import type { RecoveryState } from '../../packages/plugin-sdk/recovery-state'
import { isTuiAgent } from '../tui-agent-config'
import type { RuntimeTerminalWait } from '../runtime-terminal-contracts'
import type { TuiAgent } from '../tui-agent'
import { AdaptiveLoopConfigSchema } from './adaptive-objective'
import { AdaptiveLoopStatusSchema } from './adaptive-loop-status'
import { ObjectiveExplanationSchema } from './adaptive-observation'
import { AGENT_PLAN_NEEDS_ADAPTIVE, LoopAgentPlanSchema } from './loop-agent-plan'
import { LoopAgentsSummarySchema } from './loop-agent-report'
import { BUDGET_NEEDS_ADAPTIVE, LoopBudgetConfigSchema } from './loop-budget-config'
import { LoopBudgetSummarySchema } from './loop-budget-report'
import { LoopOwnerDecisionsSchema, LoopRevisionsSchema } from './loop-owner-decision'
import { LoopResultQuestionSchema } from './loop-checkpoint'
import { LoopRaceSummarySchema } from './loop-race'
import { LoopRaceConfigSchema, RACE_NEEDS_ADAPTIVE } from './loop-race-config'
import { CHECKPOINTS_NEED_OBJECTIVE, LoopCheckpointPolicySchema } from './loop-checkpoint-policy'
import { LoopHandoffConfigSchema } from './loop-handoff'
import { LoopRefereeConfigSchema, REFEREE_NEEDS_OBJECTIVE } from './loop-referee'
import { LoopResetApprovalSchema, RESET_APPROVAL_NEEDS_OBJECTIVE } from './loop-reset-approval'

export const LOOP_NO_PROGRESS_ITERATIONS = 3
export const LOOP_RECENT_ITERATIONS_LIMIT = 50

const TimestampMsSchema = z.number().int().nonnegative()

export const LoopPresetSchema = z.enum(['until-done', 'interval', 'queue'])
export type LoopPreset = z.infer<typeof LoopPresetSchema>

export const LoopSessionPolicySchema = z.enum(['fresh', 'continue'])
export type LoopSessionPolicy = z.infer<typeof LoopSessionPolicySchema>

export function defaultSessionPolicyForPreset(preset: LoopPreset): LoopSessionPolicy {
  return preset === 'until-done' ? 'fresh' : 'continue'
}

export const LoopPromptSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('repeat'), body: z.string() }).strict(),
  z.object({ kind: z.literal('queue'), repeatQueue: z.boolean() }).strict()
])
export type LoopPromptSource = z.infer<typeof LoopPromptSourceSchema>

export const LoopPacingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('on-idle') }).strict(),
  z
    .object({
      kind: z.literal('interval'),
      minutes: z.number().int().min(1),
      anchor: z.enum(['from-end', 'wall-clock'])
    })
    .strict()
])
export type LoopPacing = z.infer<typeof LoopPacingSchema>

export const LoopDoneSchema = z
  .object({
    check: z
      .object({
        command: z.string(),
        timeoutSeconds: z.number().int().min(1).max(600),
        runWhen: z.enum(['every-iteration', 'on-claim'])
      })
      .strict()
      .optional(),
    evaluator: z.object({ condition: z.string() }).strict().optional()
  })
  .strict()
export type LoopDone = z.infer<typeof LoopDoneSchema>

export const LoopCapsSchema = z
  .object({
    maxIterations: z.number().int().min(1).optional(),
    maxActiveMinutes: z.number().int().min(1).optional(),
    maxCostUsd: z.number().positive().optional()
  })
  .strict()
export type LoopCaps = z.infer<typeof LoopCapsSchema>

export const LoopConfigSchema = z
  .object({
    promptSource: LoopPromptSourceSchema,
    pacing: LoopPacingSchema,
    sessionPolicy: LoopSessionPolicySchema,
    done: LoopDoneSchema,
    caps: LoopCapsSchema,
    noProgress: z.boolean(),
    protectedPaths: z.array(z.string()).optional(),
    checkpointCommits: z.boolean(),
    askBeforeNext: z.boolean(),
    resumeAtLimitReset: z.boolean(),
    /** Absent on a Standard loop. An adaptive loop takes its signals from here, so `done` is empty. */
    adaptive: AdaptiveLoopConfigSchema.optional(),
    /** Keeps verified results to return to. Only an adaptive loop has any. */
    checkpoints: LoopCheckpointPolicySchema.optional(),
    /** Adaptive loops only, and beside the objective so an edit of one can't drop the other. */
    budget: LoopBudgetConfigSchema.optional(),
    /** Chooses what each new worker inherits; absent, `sessionPolicy` decides as before. */
    handoff: LoopHandoffConfigSchema.optional(),
    /** Asks after an iteration whether its approach still pays off. Only on an adaptive loop. */
    referee: LoopRefereeConfigSchema.optional(),
    /** Adds what Code Intelligence cites about the loop's changes to each prompt. Decides nothing. */
    flowQueries: z.boolean().optional(),
    /** Adaptive loops only: other approaches, other agents and an independent critic. */
    agents: LoopAgentPlanSchema.optional(),
    /** Adaptive loops only. Absent, the loop never races approaches. */
    race: LoopRaceConfigSchema.optional(),
    /** Adaptive loops only. Absent, the host starts a fresh session for stuck work without asking. */
    resetApproval: LoopResetApprovalSchema.optional()
  })
  .strict()
export type LoopConfig = z.infer<typeof LoopConfigSchema>

/** Whether the config names a done check or evaluator as well as an objective of its own. */
export function hasCompetingDoneSignals(config: Pick<LoopConfig, 'adaptive' | 'done'>): boolean {
  return (
    config.adaptive !== undefined &&
    (config.done.check !== undefined || config.done.evaluator !== undefined)
  )
}

export const COMPETING_DONE_SIGNALS =
  'An adaptive loop takes its signals from its objective; clear the done check and evaluator'

export const PauseReasonSchema = z.enum([
  'user',
  'cap-iterations',
  'cap-time',
  'cap-cost',
  'no-progress',
  'protected-path',
  'agent-blocked',
  'agent-decide',
  'crashed',
  'usage-limit',
  'interrupted-by-restart',
  'unverifiable',
  'ask-before-next',
  'queue-exhausted',
  'measurement-unavailable',
  'checkpoint-recovery',
  'handoff'
])
export type PauseReason = z.infer<typeof PauseReasonSchema>

export const LoopStateSchema = z.enum(['running', 'needs-you', 'paused', 'completed', 'stopped'])
export type LoopState = z.infer<typeof LoopStateSchema>

export const IterationEndReasonSchema = z.enum(['settled', 'crashed', 'interrupted', 'stopped'])
export type IterationEndReason = z.infer<typeof IterationEndReasonSchema>

export const IterationPhaseSchema = z.enum([
  'relaunching',
  'sending',
  'working',
  'needs-you',
  'checking',
  'evaluating',
  'waiting'
])
export type IterationPhase = z.infer<typeof IterationPhaseSchema>

export const IterationSummarySchema = z
  .object({
    n: z.number().int().nonnegative(),
    attempt: z.number().int().nonnegative(),
    startedAt: TimestampMsSchema,
    endedAt: TimestampMsSchema.nullable(),
    endReason: IterationEndReasonSchema.nullable(),
    checkPass: z.boolean().nullable(),
    evaluatorVerdict: z.enum(['met', 'not-met']).nullable(),
    added: z.number().int().nonnegative().nullable(),
    removed: z.number().int().nonnegative().nullable(),
    costUsd: z.number().nullable()
  })
  .strict()
export type IterationSummary = z.infer<typeof IterationSummarySchema>

export const LoopSnapshotSchema = z
  .object({
    id: z.string().min(1),
    worktreeId: z.string().min(1),
    name: z.string(),
    agent: z.string().refine(isTuiAgent),
    preset: LoopPresetSchema,
    config: LoopConfigSchema,
    state: LoopStateSchema,
    pauseReason: PauseReasonSchema.optional(),
    pauseDetail: z.string().optional(),
    tab: z.object({ tabId: z.string(), paneKey: z.string() }).strict().optional(),
    iterationsCompleted: z.number().int().nonnegative(),
    currentIteration: z
      .object({
        n: z.number().int().nonnegative(),
        startedAt: TimestampMsSchema,
        phase: IterationPhaseSchema
      })
      .strict()
      .optional(),
    detached: z.boolean(),
    skippedTicks: z.number().int().nonnegative(),
    activeMs: z.number().nonnegative(),
    costUsd: z.number().optional(),
    nextIterationAt: TimestampMsSchema.optional(),
    unverifiableSince: TimestampMsSchema.optional(),
    pendingQuestion: z
      .object({ kind: z.enum(['blocked', 'decide']), text: z.string() })
      .strict()
      .optional(),
    queue: z
      .array(
        z
          .object({
            id: z.string(),
            position: z.number().int().nonnegative(),
            body: z.string(),
            state: z.enum(['pending', 'in-flight', 'done'])
          })
          .strict()
      )
      .optional(),
    recentIterations: z.array(IterationSummarySchema).max(LOOP_RECENT_ITERATIONS_LIMIT),
    warnings: z.array(z.string()).optional(),
    /** The objective's revision and the host's latest decision about it; absent on Standard loops. */
    objective: z
      .object({
        revision: z.number().int().min(1),
        decision: z
          .object({ at: TimestampMsSchema, explanation: ObjectiveExplanationSchema })
          .strict()
          .optional()
      })
      .strict()
      .optional(),
    /** What an adaptive loop has spent, holds and has left; absent on Standard loops. */
    budget: LoopBudgetSummarySchema.optional(),
    ownerDecisions: LoopOwnerDecisionsSchema.optional(),
    resultQuestion: LoopResultQuestionSchema.optional(),
    revisions: LoopRevisionsSchema.optional(),
    /** Who works now and what comes next; absent without an agent plan. */
    agents: LoopAgentsSummarySchema.optional(),
    /** What a person chose for the loop's own agent; absent on Standard loops and when they didn't. */
    ownAgent: z
      .object({ model: z.string().optional(), effort: z.string().optional() })
      .strict()
      .optional(),
    /** The latest race; absent until the loop raced. */
    race: LoopRaceSummarySchema.optional(),
    /** Why an adaptive loop waits and what is uncertain. An older host sends none. */
    recovery: z.custom<RecoveryState>().optional()
  })
  .strict()
export type LoopSnapshot = Omit<z.infer<typeof LoopSnapshotSchema>, 'agent'> & { agent: TuiAgent }

export const LoopWorktreeSummarySchema = z
  .object({
    loopCount: z.number().int().nonnegative(),
    primary: z
      .object({
        id: z.string().min(1),
        name: z.string(),
        state: LoopStateSchema,
        pauseReason: PauseReasonSchema.optional(),
        iterationsCompleted: z.number().int().nonnegative(),
        maxIterations: z.number().int().min(1).optional(),
        /** Absent on Standard loops. */
        goalStatus: AdaptiveLoopStatusSchema.optional(),
        /** The loop's results trade off and a person has to say which one to prefer. */
        asksForResult: z.literal(true).optional(),
        /** The loop's latest race, while it is open. */
        race: LoopRaceSummarySchema.pick({ state: true, workers: true }).optional()
      })
      .strict()
  })
  .strict()
export type LoopWorktreeSummary = z.infer<typeof LoopWorktreeSummarySchema>

export const LoopLaunchOverridesSchema = z
  .object({
    agentArgs: z.string().optional(),
    model: z.string().optional(),
    optionValues: z.record(z.string(), z.union([z.string(), z.boolean()])).optional()
  })
  .strict()

export const LoopCreateInputSchema = z
  .object({
    worktreeId: z.string().min(1),
    name: z.string().min(1),
    agent: z.string().refine(isTuiAgent),
    preset: LoopPresetSchema,
    config: LoopConfigSchema,
    launchOverrides: LoopLaunchOverridesSchema.optional(),
    queueItems: z.array(z.string().min(1)).optional(),
    /** The draft this came from, as the host issued it. It starts at most one loop. */
    operationId: z.string().min(1).max(64).optional()
  })
  .strict()
  .refine(
    (input) => input.config.promptSource.kind !== 'queue' || (input.queueItems?.length ?? 0) > 0,
    { message: 'A queue loop needs at least one queue item', path: ['queueItems'] }
  )
  .refine((input) => !hasCompetingDoneSignals(input.config), {
    message: COMPETING_DONE_SIGNALS,
    path: ['config', 'done']
  })
  .refine(({ config }) => !config.checkpoints || config.adaptive !== undefined, {
    message: CHECKPOINTS_NEED_OBJECTIVE,
    path: ['config', 'checkpoints']
  })
  .refine(({ config }) => !config.referee || config.adaptive !== undefined, {
    message: REFEREE_NEEDS_OBJECTIVE,
    path: ['config', 'referee']
  })
  .refine(({ config }) => !config.budget || config.adaptive !== undefined, {
    message: BUDGET_NEEDS_ADAPTIVE,
    path: ['config', 'budget']
  })
  .refine(({ config }) => !config.agents || config.adaptive !== undefined, {
    message: AGENT_PLAN_NEEDS_ADAPTIVE,
    path: ['config', 'agents']
  })
  .refine(({ config }) => !config.race || config.adaptive !== undefined, {
    message: RACE_NEEDS_ADAPTIVE,
    path: ['config', 'race']
  })
  .refine(({ config }) => !config.resetApproval || config.adaptive !== undefined, {
    message: RESET_APPROVAL_NEEDS_OBJECTIVE,
    path: ['config', 'resetApproval']
  })
export type LoopCreateInput = Omit<z.infer<typeof LoopCreateInputSchema>, 'agent'> & {
  agent: TuiAgent
}

export const LoopErrorCodeSchema = z.enum([
  'loop_not_found',
  'loop_invalid_transition',
  'loop_runtime_unavailable',
  'loop_check_unsupported_host',
  'loop_evaluator_unavailable',
  'loop_checkpoint_unavailable',
  'loop_store_read_only',
  /** The request was made against an older version of the loop. */
  'loop_changed',
  'loop_decision_required',
  'loop_decision_stale',
  'loop_config_unsupported',
  /** A loop's own agent asked to change its limits or goal. */
  'loop_limit_refused',
  /** A loop won't pay for one more agent, and none was started. The message says why. */
  'loop_start_refused'
])
export type LoopErrorCode = z.infer<typeof LoopErrorCodeSchema>

export const CheckOutcomeSchema = z
  .object({
    ran: z.boolean(),
    pass: z.boolean(),
    exitCode: z.number().int().nullable(),
    timedOut: z.boolean(),
    stdoutTail: z.string(),
    stderrTail: z.string(),
    durationMs: z.number().nonnegative(),
    error: z.string().optional()
  })
  .strict()
export type CheckOutcome = z.infer<typeof CheckOutcomeSchema>

export const EvaluatorVerdictSchema = z
  .object({ verdict: z.enum(['met', 'not-met']), reason: z.string() })
  .strict()
export type EvaluatorVerdict = z.infer<typeof EvaluatorVerdictSchema>

export const TreeSnapshotSchema = z
  .object({ treeId: z.string(), headSha: z.string().nullable() })
  .strict()
export type TreeSnapshot = z.infer<typeof TreeSnapshotSchema>

export const DiffStatsSchema = z
  .object({
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    files: z.array(z.string())
  })
  .strict()
export type DiffStats = z.infer<typeof DiffStatsSchema>

export const UsageTotalsSchema = z
  .object({
    providerSessionId: z.string(),
    costUsd: z.number().nullable(),
    totalTokens: z.number().nonnegative(),
    /** Every place the session worked; `isPartial` when some of its tokens have no price. */
    wholeSession: z
      .object({ costUsd: z.number().nullable(), isPartial: z.boolean() })
      .strict()
      .optional()
  })
  .strict()
export type UsageTotals = z.infer<typeof UsageTotalsSchema>

export const ParsedMarkerSchema = z
  .object({ kind: z.enum(['done', 'blocked', 'decide']), text: z.string().optional() })
  .strict()
export type ParsedMarker = z.infer<typeof ParsedMarkerSchema>

export const IterationRecordSchema = z
  .object({
    n: z.number().int().nonnegative(),
    attempt: z.number().int().nonnegative(),
    startedAt: TimestampMsSchema,
    endedAt: TimestampMsSchema,
    endReason: IterationEndReasonSchema,
    check: CheckOutcomeSchema.nullable(),
    evaluator: EvaluatorVerdictSchema.nullable(),
    diff: DiffStatsSchema.nullable(),
    treeBefore: z.string().nullable(),
    treeAfter: z.string().nullable(),
    costUsd: z.number().nullable(),
    markers: z.array(ParsedMarkerSchema),
    protectedPathHits: z.array(z.string()),
    checkpointCommit: z.string().nullable(),
    /** The queue item claim the iteration worked on; see `queueClaimKey`. */
    queueClaim: z.string().nullable().optional()
  })
  .strict()
export type IterationRecord = z.infer<typeof IterationRecordSchema> & {
  /** The agent was given nothing. For the host's own decisions; no client is sent this. */
  unsent?: boolean
}

/** The observer's `IterationSettlement` kinds, plus `unconfirmed` for a send with no known outcome. */
export type IterationSettlementKind =
  | 'settled'
  | 'crashed'
  | 'unverifiable'
  | 'aborted'
  | 'unconfirmed'

export type IterationEvidence = IterationRecord & {
  settlement: IterationSettlementKind
  usageLimit: { provider: 'claude' | 'codex'; resetsAt: number | null } | null
}

export const LoopRuntimeStateSchema = z
  .object({
    state: LoopStateSchema,
    iterationsCompleted: z.number().int().nonnegative(),
    activeMs: z.number().nonnegative(),
    costUsd: z.number().nullable(),
    consecutiveCrashesThisIteration: z.number().int().nonnegative(),
    maxIterationsGranted: z.number().int().nullable(),
    lastIterationEndedAt: TimestampMsSchema.nullable(),
    nextWallClockTickAt: TimestampMsSchema.nullable()
  })
  .strict()
export type LoopRuntimeState = z.infer<typeof LoopRuntimeStateSchema>

export const HoldSignalsSchema = z
  .object({
    userPaused: z.boolean(),
    stopRequested: z.enum(['after-iteration', 'now']).nullable(),
    awaitingApproval: z.boolean(),
    connection: z.enum(['live', 'unverifiable']),
    userTyping: z.boolean()
  })
  .strict()
export type HoldSignals = z.infer<typeof HoldSignalsSchema>

export const WaitReasonSchema = z.enum([
  'pacing',
  'user-typing',
  'agent-busy',
  'unverifiable',
  'limit-reset',
  'sampling'
])
export type WaitReason = z.infer<typeof WaitReasonSchema>

export type NeedsYouReason =
  | 'permission'
  | 'interactive-prompt'
  | 'blocked-state'
  | NonNullable<RuntimeTerminalWait['blockedReason']>

export const LoopEditPatchSchema = LoopConfigSchema.partial()
  .extend({
    name: z.string().min(1).optional(),
    /** Null returns the loop to Standard. */
    adaptive: AdaptiveLoopConfigSchema.nullable().optional(),
    /** Null stops taking checkpoints; the ones already kept stay restorable. */
    checkpoints: LoopCheckpointPolicySchema.nullable().optional(),
    /** Null removes the budget. */
    budget: LoopBudgetConfigSchema.nullable().optional(),
    /** Null returns the loop to `sessionPolicy`. */
    handoff: LoopHandoffConfigSchema.nullable().optional(),
    /** Null stops asking for advice. */
    referee: LoopRefereeConfigSchema.nullable().optional(),
    /** Null leaves the loop to its own agent alone. */
    agents: LoopAgentPlanSchema.nullable().optional(),
    /** Null stops racing. */
    race: LoopRaceConfigSchema.nullable().optional(),
    /** Null lets the host start fresh sessions without asking. */
    resetApproval: LoopResetApprovalSchema.nullable().optional()
  })
  .strict()
export type LoopEditPatch = z.infer<typeof LoopEditPatchSchema>

export const QueueOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('add'),
      body: z.string(),
      position: z.number().int().nonnegative().optional()
    })
    .strict(),
  z.object({ op: z.literal('edit'), id: z.string().min(1), body: z.string() }).strict(),
  z
    .object({
      op: z.literal('move'),
      id: z.string().min(1),
      position: z.number().int().nonnegative()
    })
    .strict(),
  z.object({ op: z.literal('remove'), id: z.string().min(1) }).strict()
])
export type QueueOp = z.infer<typeof QueueOpSchema>
