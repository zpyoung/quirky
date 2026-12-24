import { z } from 'zod'
import { BudgetPolicySchema } from '../fork-heimdall/budget'
import { AutomationSchedulerOwnerSchema } from '../fork-heimdall/watcher-types'
import {
  OBJECTIVE_GATES_MAX,
  OBJECTIVE_TEXT_MAX_LENGTH,
  ObjectiveGateSchema,
  ObjectiveLandingBarSchema,
  ObjectiveRoleAgentsSchema,
  ObjectiveTerritoryGlobSchema,
  ObjectiveTierSchema,
  objectiveCapabilityModes
} from '../fork-heimdall-objective/contract-types'
import {
  LoopCapsSchema,
  LoopDoneSchema,
  LoopPacingSchema,
  LoopPromptSourceSchema,
  LoopSessionPolicySchema,
  type LoopDone
} from '../fork-loops/loop-types'

export const NonEmpty = z.string().trim().min(1)
export const NoArgs = z.object({}).strict()
export const WorktreeArgs = z.object({ worktree: NonEmpty }).strict()
export const LoopArgs = z.object({ loopId: NonEmpty }).strict()
export const WatcherArgs = z.object({ watcherId: NonEmpty }).strict()
export const AutomationArgs = z.object({ id: NonEmpty }).strict()
export const AgentIdArg = z.string().trim().min(1).max(64)
/** The one permission choice a launch may make, and only where it adds checking. */
export const AskBeforeCommands = {
  arg: z
    .literal('ask')
    .describe(
      "Start this one agent asking before it runs commands or edits when the settings give it more access. It is refused, and nothing starts, when the settings already check more, the agent's command override sets its own permissions, or the agent can't ask (terminal agents other than Claude or Codex, plugin chats). Codex asks when it judges a command needs approval."
    ),
  /** `worktree.create`'s field for it, the one the New workspace window sends. */
  startup: (mode: 'ask' | undefined) =>
    mode === undefined
      ? {}
      : { startupLaunchOverrides: { optionValues: { permissionMode: mode } } },
  /** `agent.launch`'s field for it, read by chats and terminals alike. */
  session: (mode: 'ask' | undefined) =>
    mode === undefined ? {} : { sessionOptions: { permissionMode: mode } }
}
export const PromptArg = z
  .string()
  .min(1)
  .max(64 * 1024)

/** Answer fields shared by the avatar's question and settlement paths. */
export const AvatarAnswerFields = z
  .object({
    optionId: NonEmpty.optional(),
    text: z.string().min(1).optional(),
    // the agent SDK cannot serialize a record nested in the core verb union
    answers: z
      .looseObject({})
      .optional()
      .describe(
        'For a CLI ask card: answers keyed by question id, using ask.answer values (select: {value, source: "option"}, multiselect: {values}, other types: {value}).'
      ),
    skipped: z.array(z.string()).optional()
  })
  .strict()
  .refine(
    (answer) =>
      answer.answers === undefined
        ? answer.skipped === undefined
        : answer.optionId === undefined && answer.text === undefined,
    { message: 'Use either optionId/text or answers with optional skipped ids' }
  )

/** An answer to a question: an option, free text, or a complete CLI ask submission. */
export const AvatarAnswerArgs = AvatarAnswerFields.refine(
  (answer) =>
    answer.optionId !== undefined || answer.text !== undefined || answer.answers !== undefined,
  { message: 'An answer needs an optionId, text, or answers keyed by question id' }
)

/** The methods an intent verb's routes may return, from its op-to-method table. */
export function routedMethods(table: Record<string, string>): readonly [string, ...string[]] {
  const [first, ...rest] = Object.values(table)
  if (first === undefined) {
    throw new Error('A routed verb needs at least one method')
  }
  return [first, ...rest]
}

export function noParams(): undefined {
  return undefined
}

export function localWatcherTarget(watcherId: string) {
  return { watcherId, connectionId: null, pairingRevision: null }
}

export function loopDoneCommands(done: LoopDone | undefined): string[] {
  const command = done?.check?.command
  return command === undefined ? [] : [command]
}

export const AvatarLoopConfigArgs = z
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
    resumeAtLimitReset: z.boolean()
  })
  .strict()

// caps are deliberately absent: only a confirmed rule via avatar_settle, or you, raise a cap
export const AvatarLoopEditPatchArgs = z
  .object({
    name: NonEmpty.optional(),
    promptSource: LoopPromptSourceSchema.optional(),
    pacing: LoopPacingSchema.optional(),
    sessionPolicy: LoopSessionPolicySchema.optional(),
    done: LoopDoneSchema.optional(),
    noProgress: z.boolean().optional(),
    protectedPaths: z.array(z.string()).optional(),
    checkpointCommits: z.boolean().optional(),
    askBeforeNext: z.boolean().optional(),
    resumeAtLimitReset: z.boolean().optional()
  })
  .strict()

export const AvatarPrecheckArgs = z
  .object({
    command: NonEmpty,
    timeoutSeconds: z.number().int().positive().optional()
  })
  .strict()

/**
 * The watcher owner fence `heimdall:command` checks, with plain strings where the method's own
 * schema uses custom types: the tool's JSON schema can't carry those, and the method re-checks them.
 */
export const AvatarWatcherOwnerFenceArgs = z
  .object({
    executionHostId: NonEmpty,
    schedulerOwner: AutomationSchedulerOwnerSchema,
    workspaceKey: NonEmpty,
    revision: z.number().int().nonnegative()
  })
  .strict()

export const AvatarHeimdallCommandArgs = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pause') }).strict(),
  z.object({ kind: z.literal('resume') }).strict(),
  z.object({ kind: z.literal('disarm') }).strict(),
  z.object({ kind: z.literal('stop-worker'), dispatchId: NonEmpty }).strict(),
  z.object({ kind: z.literal('adjust-budget'), budget: BudgetPolicySchema }).strict(),
  z
    .object({
      kind: z.literal('set-concurrency'),
      maxConcurrency: z.number().int().min(1).max(1024)
    })
    .strict()
])

/** The only `heimdall:command` kinds the avatar may send. */
export const AVATAR_HEIMDALL_COMMAND_KINDS: ReadonlySet<string> = new Set([
  'pause',
  'resume',
  'disarm',
  'stop-worker',
  'adjust-budget',
  'set-concurrency'
])
export const HEIMDALL_STOPPING_KINDS: ReadonlySet<string> = new Set(['pause', 'stop-worker'])

export const AvatarHeimdallEnrollArgs = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('objective'),
      repoId: NonEmpty,
      worktreeId: NonEmpty.nullable(),
      objectiveText: z.string().trim().min(1).max(OBJECTIVE_TEXT_MAX_LENGTH),
      tier: ObjectiveTierSchema,
      landingBar: ObjectiveLandingBarSchema,
      maxConcurrency: z.number().int().min(1).max(1024),
      writeTerritory: z.array(ObjectiveTerritoryGlobSchema).min(1).max(64),
      roleAgents: ObjectiveRoleAgentsSchema.optional(),
      gates: z.array(ObjectiveGateSchema).max(OBJECTIVE_GATES_MAX).optional(),
      budget: BudgetPolicySchema
    })
    .strict(),
  z
    .object({
      kind: z.literal('hosted-review'),
      repoId: NonEmpty,
      worktreeId: NonEmpty,
      branchUpdateMode: z.enum(['merge-base-update', 'rebase']),
      budget: BudgetPolicySchema
    })
    .strict()
])
export type AvatarHeimdallEnrollArgs = z.infer<typeof AvatarHeimdallEnrollArgs>

// a watcher's own merge stays gated, so it never merges around the avatar's merge rules
export function heimdallEnrollParams(args: AvatarHeimdallEnrollArgs) {
  if (args.kind === 'objective') {
    return {
      input: {
        kind: args.kind,
        repoId: args.repoId,
        worktreeId: args.worktreeId,
        capabilities: objectiveCapabilityModes(args.landingBar),
        budget: args.budget,
        kindPayload: {
          objectiveText: args.objectiveText,
          tier: args.tier,
          landingBar: args.landingBar,
          maxConcurrency: args.maxConcurrency,
          workspaceKind: 'git' as const,
          writeTerritory: args.writeTerritory,
          roleAgents: args.roleAgents ?? {},
          sitterOverrides: { merge: 'gated' as const },
          ...(args.gates === undefined ? {} : { gates: args.gates })
        }
      },
      owner: null
    }
  }
  return {
    input: {
      kind: args.kind,
      repoId: args.repoId,
      worktreeId: args.worktreeId,
      capabilities: {
        updateBranch: 'on' as const,
        resolveConflicts: 'on' as const,
        fixChecks: 'on' as const,
        merge: 'gated' as const
      },
      budget: args.budget,
      kindPayload: {
        branchUpdateMode: args.branchUpdateMode,
        mergeMethod: null,
        mergeCheckScope: 'required' as const
      }
    },
    owner: null
  }
}

export function heimdallEnrollCommands(params: ReturnType<typeof heimdallEnrollParams>): string[] {
  const payload = params.input.kindPayload
  return 'gates' in payload && payload.gates !== undefined
    ? payload.gates.map((gate) => gate.command)
    : []
}

export const AvatarAutomationUpdateArgs = z
  .object({
    id: NonEmpty,
    updates: z
      .object({
        name: NonEmpty.optional(),
        prompt: PromptArg.optional(),
        precheck: AvatarPrecheckArgs.nullable().optional(),
        rrule: NonEmpty.optional(),
        dtstart: z.number().optional(),
        timezone: NonEmpty.optional(),
        enabled: z.boolean().optional()
      })
      .strict()
  })
  .strict()
