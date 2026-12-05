import { z } from 'zod'
import { LoopPresetSchema } from '../fork-loops/loop-types'
import { avatarTargetSchema, ruleScopeSchema } from './avatar-schema'
import {
  ACTION_RULE_EFFECT_VALUES,
  AVATAR_RULE_KIND_VALUES,
  INBOX_ITEM_KIND_VALUES
} from './avatar-types'
import { AVATAR_READ_VERBS } from './avatar-read-verbs'
import { inHostVerb, rpcVerb, targetOf, type AvatarVerb } from './avatar-verb-definition'
import {
  AVATAR_HEIMDALL_COMMAND_KINDS,
  AgentIdArg,
  AutomationArgs,
  AvatarAutomationUpdateArgs,
  AvatarHeimdallCommandArgs,
  AvatarHeimdallEnrollArgs,
  AvatarLoopConfigArgs,
  AvatarLoopEditPatchArgs,
  AvatarPrecheckArgs,
  AvatarWatcherOwnerFenceArgs,
  HEIMDALL_STOPPING_KINDS,
  LoopArgs,
  NonEmpty,
  PromptArg,
  WorktreeArgs,
  heimdallEnrollCommands,
  heimdallEnrollParams,
  localWatcherTarget,
  loopDoneCommands
} from './avatar-verb-arg-schemas'

const START_WORK_VERBS = [
  rpcVerb({
    name: 'worktree.create',
    method: 'worktree.create',
    summary: 'Create a new Quirky-managed worktree',
    effect: 'mutate',
    startsWork: true,
    args: z
      .object({
        repo: NonEmpty,
        agent: AgentIdArg,
        prompt: PromptArg.optional(),
        name: NonEmpty.optional(),
        displayName: NonEmpty.optional(),
        baseBranch: NonEmpty.optional()
      })
      .strict(),
    toParams: (args) => ({
      repo: args.repo,
      name: args.name,
      displayName: args.displayName,
      baseBranch: args.baseBranch,
      startupAgent: args.agent,
      startupPrompt: args.prompt
    }),
    target: (args, hostId) => targetOf('repo', args.repo, hostId, args.repo),
    prompts: (params) => (params.startupPrompt === undefined ? [] : [params.startupPrompt])
  }),
  rpcVerb({
    name: 'agent.launch',
    method: 'agent.launch',
    summary: 'Start an agent in an existing workspace, as a chat or a terminal',
    effect: 'mutate',
    startsWork: true,
    args: z
      .object({
        worktree: NonEmpty,
        agent: AgentIdArg,
        engine: AgentIdArg.optional(),
        prompt: PromptArg
      })
      .strict(),
    toParams: (args) => ({
      agent: args.agent,
      ...(args.engine === undefined ? {} : { engine: args.engine }),
      target: { kind: 'existing' as const, worktree: args.worktree },
      prompt: { text: args.prompt, delivery: 'submit' as const },
      presentation: 'background' as const
    }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId),
    prompts: (params) => [params.prompt.text]
  }),
  rpcVerb({
    name: 'workstream.create',
    method: 'workstream.create',
    summary: 'Start a workstream with an orchestrator agent',
    effect: 'mutate',
    startsWork: true,
    args: z
      .object({
        name: NonEmpty.optional(),
        orchestratorAgent: AgentIdArg,
        orchestratorModel: NonEmpty.optional()
      })
      .strict(),
    toParams: (args) => ({
      name: args.name,
      orchestratorAgent: args.orchestratorAgent,
      orchestratorModel: args.orchestratorModel
    })
  }),
  rpcVerb({
    name: 'loops:create',
    method: 'loops:create',
    summary: 'Start an agent loop in a worktree',
    effect: 'mutate',
    startsWork: true,
    args: z
      .object({
        worktreeId: NonEmpty,
        name: NonEmpty,
        agent: AgentIdArg,
        preset: LoopPresetSchema,
        config: AvatarLoopConfigArgs,
        queueItems: z.array(NonEmpty).optional()
      })
      .strict(),
    toParams: (args) => ({
      worktreeId: args.worktreeId,
      name: args.name,
      agent: args.agent,
      preset: args.preset,
      config: args.config,
      ...(args.queueItems === undefined ? {} : { queueItems: args.queueItems })
    }),
    target: (args, hostId) => targetOf('worktree', args.worktreeId, hostId),
    shellCommands: (params) => loopDoneCommands(params.config.done),
    prompts: (params) => [
      ...(params.config.promptSource.kind === 'repeat' ? [params.config.promptSource.body] : []),
      ...(params.queueItems ?? [])
    ],
    uncapped: (params) => params.config.caps.maxIterations === undefined
  }),
  rpcVerb({
    name: 'heimdall:enroll',
    method: 'heimdall:enroll',
    summary: 'Enroll a Heimdall watcher on a worktree: an objective or a hosted review',
    effect: 'mutate',
    startsWork: true,
    args: AvatarHeimdallEnrollArgs,
    toParams: heimdallEnrollParams,
    target: (args, hostId) =>
      args.worktreeId === null
        ? targetOf('repo', args.repoId, hostId, args.repoId)
        : targetOf('worktree', args.worktreeId, hostId, args.repoId),
    shellCommands: heimdallEnrollCommands,
    prompts: (params) =>
      params.input.kind === 'objective' ? [params.input.kindPayload.objectiveText] : [],
    scopeChange: (params, state) =>
      params.input.kind === 'objective' && state.replacesExistingObjective !== false
  }),
  rpcVerb({
    name: 'automation.create',
    method: 'automation.create',
    summary: 'Create a scheduled Quirky automation',
    effect: 'mutate',
    startsWork: true,
    args: z
      .object({
        name: NonEmpty,
        prompt: PromptArg,
        agentId: AgentIdArg,
        rrule: NonEmpty,
        dtstart: z.number(),
        timezone: NonEmpty.optional(),
        repo: NonEmpty.optional(),
        workspace: NonEmpty.optional(),
        workspaceMode: z.enum(['existing', 'new_per_run']).optional(),
        baseBranch: NonEmpty.optional(),
        precheck: AvatarPrecheckArgs.optional(),
        enabled: z.boolean().optional()
      })
      .strict(),
    toParams: (args) => ({ ...args }),
    target: (args, hostId) => {
      if (args.repo !== undefined) {
        return targetOf('repo', args.repo, hostId, args.repo)
      }
      return args.workspace === undefined ? null : targetOf('worktree', args.workspace, hostId)
    },
    shellCommands: (params) => (params.precheck === undefined ? [] : [params.precheck.command]),
    prompts: (params) => [params.prompt]
  }),
  rpcVerb({
    name: 'automation.runNow',
    method: 'automation.runNow',
    summary: 'Run an Quirky automation now',
    effect: 'mutate',
    startsWork: true,
    args: AutomationArgs,
    toParams: (args) => ({ id: args.id }),
    target: (args, hostId) => targetOf('automation', args.id, hostId)
  })
] as const

const STEER_VERBS = [
  rpcVerb({
    name: 'loops:pause',
    method: 'loops:pause',
    summary: 'Pause a loop after the current iteration',
    effect: 'mutate',
    stopsWork: true,
    args: LoopArgs,
    toParams: (args) => ({ loopId: args.loopId, mode: 'after-iteration' as const }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'loops:resume',
    method: 'loops:resume',
    summary: 'Resume a paused loop, optionally granting more iterations',
    effect: 'mutate',
    args: LoopArgs,
    toParams: (args) => ({ loopId: args.loopId }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'loops:stop',
    method: 'loops:stop',
    summary: 'Stop a loop after the current iteration, or immediately with --now',
    effect: 'mutate',
    stopsWork: true,
    args: z.object({ loopId: NonEmpty, now: z.boolean().optional() }).strict(),
    toParams: (args) => ({
      loopId: args.loopId,
      mode: args.now === true ? ('now' as const) : ('after-iteration' as const)
    }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'loops:steer',
    method: 'loops:steer',
    summary: 'Add a note to the next iteration prompt',
    effect: 'mutate',
    args: z.object({ loopId: NonEmpty, text: PromptArg }).strict(),
    toParams: (args) => ({ loopId: args.loopId, text: args.text }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'loops:edit',
    method: 'loops:edit',
    summary: 'Change a loop prompt, done signal, caps, or options',
    effect: 'mutate',
    args: z.object({ loopId: NonEmpty, patch: AvatarLoopEditPatchArgs }).strict(),
    toParams: (args) => ({ loopId: args.loopId, patch: args.patch }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId),
    shellCommands: (params) => loopDoneCommands(params.patch.done),
    scopeChange: (params) =>
      params.patch.done !== undefined || params.patch.promptSource !== undefined
  }),
  rpcVerb({
    name: 'automation.update',
    method: 'automation.update',
    summary: 'Edit an Quirky automation',
    effect: 'mutate',
    args: AvatarAutomationUpdateArgs,
    toParams: (args) => ({ id: args.id, updates: args.updates }),
    target: (args, hostId) => targetOf('automation', args.id, hostId),
    shellCommands: (params) =>
      params.updates.precheck === undefined || params.updates.precheck === null
        ? []
        : [params.updates.precheck.command],
    scopeChange: (params) =>
      params.updates.prompt !== undefined ||
      params.updates.rrule !== undefined ||
      params.updates.dtstart !== undefined ||
      params.updates.timezone !== undefined
  }),
  rpcVerb({
    name: 'heimdall:command',
    method: 'heimdall:command',
    summary: 'Pause, resume, re-budget or re-cap a Heimdall watcher, or stop one of its workers',
    effect: 'mutate',
    args: z
      .object({
        watcherId: NonEmpty,
        expectedOwner: AvatarWatcherOwnerFenceArgs,
        command: AvatarHeimdallCommandArgs
      })
      .strict(),
    toParams: (args) => ({
      target: localWatcherTarget(args.watcherId),
      expectedOwner: args.expectedOwner,
      command: args.command
    }),
    target: (args, hostId) => targetOf('watcher', args.watcherId, hostId),
    constrain: (params) =>
      AVATAR_HEIMDALL_COMMAND_KINDS.has(params.command.kind)
        ? null
        : `heimdall:command kind ${params.command.kind} is not open to the avatar`,
    stopsWork: (params) => HEIMDALL_STOPPING_KINDS.has(params.command.kind)
  })
] as const

const REMOVE_AND_MERGE_VERBS = [
  rpcVerb({
    name: 'worktree.rm',
    method: 'worktree.rm',
    summary: 'Remove a worktree from Quirky and git',
    effect: 'mutate',
    args: WorktreeArgs,
    toParams: (args) => ({ worktree: args.worktree }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId),
    irreversible: (_params, state) => state.unmergedCommitCount !== 0
  }),
  rpcVerb({
    name: 'hostedReview.merge',
    method: 'hostedReview.merge',
    summary: "Merge a worktree's review once the provider's merge gates pass",
    effect: 'mutate',
    args: z
      .object({ worktree: NonEmpty, method: z.enum(['merge', 'squash', 'rebase']).optional() })
      .strict(),
    toParams: (args) => ({
      worktree: args.worktree,
      ...(args.method === undefined ? {} : { method: args.method }),
      confirm: true
    }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  })
] as const

const AnswerArgs = z
  .object({ optionId: NonEmpty.optional(), text: z.string().min(1).optional() })
  .strict()
  .refine((answer) => answer.optionId !== undefined || answer.text !== undefined, {
    message: 'An answer needs an optionId or text'
  })

const IN_HOST_VERBS = [
  inHostVerb({
    name: 'liaison_message',
    summary: "Send a message to a workstream's running liaison",
    effect: 'mutate',
    args: z.object({ workstreamId: NonEmpty, text: PromptArg }).strict()
  }),
  inHostVerb({
    name: 'avatar_settle',
    summary: 'Settle an inbox item under a confirmed rule, citing the rule',
    effect: 'mutate',
    args: z.object({ itemId: NonEmpty, ruleId: NonEmpty, answer: AnswerArgs }).strict()
  }),
  inHostVerb({
    name: 'avatar_pass',
    summary: 'Pass inbox items to the user in one batch, with an optional summary',
    effect: 'mutate',
    args: z
      .object({ itemIds: z.array(NonEmpty).min(1), summary: z.string().min(1).optional() })
      .strict()
  }),
  inHostVerb({
    name: 'avatar_rule_add',
    summary:
      'Record a standing rule the user stated, with its scope. A judgment rule settles only the item kinds it covers: name them, or the item it came from',
    effect: 'mutate',
    args: z
      .object({
        text: z.string().trim().min(1).max(2000),
        kind: z.enum(AVATAR_RULE_KIND_VALUES),
        action: z
          .object({ verb: NonEmpty, effect: z.enum(ACTION_RULE_EFFECT_VALUES) })
          .strict()
          .optional(),
        scope: ruleScopeSchema,
        itemId: NonEmpty.optional(),
        coversKinds: z
          .array(z.enum(INBOX_ITEM_KIND_VALUES))
          .min(1)
          .max(INBOX_ITEM_KIND_VALUES.length)
          .optional()
      })
      .strict()
      .refine((rule) => (rule.kind === 'action') === (rule.action !== undefined), {
        message: 'An action rule needs an action; a judgment rule has none'
      })
      .refine(
        (rule) =>
          rule.kind === 'judgment' || (rule.itemId === undefined && rule.coversKinds === undefined),
        {
          message: 'An action rule covers what its verb settles; it takes no itemId or coversKinds'
        }
      )
      .refine((rule) => rule.action === undefined || VERBS_BY_NAME.has(rule.action.verb), {
        message: 'An action rule must name a catalog verb'
      })
  }),
  inHostVerb({
    name: 'avatar_rule_remove',
    summary: 'Remove a rule the user asked to forget',
    effect: 'mutate',
    args: z.object({ ruleId: NonEmpty }).strict()
  }),
  inHostVerb({
    name: 'avatar_directive',
    summary: 'Record a temporary directive from the user, optionally until a time or for a target',
    effect: 'mutate',
    args: z
      .object({
        text: z.string().trim().min(1).max(2000),
        until: z.iso.datetime({ offset: true }).optional(),
        target: avatarTargetSchema.optional()
      })
      .strict()
  })
] as const

/**
 * The avatar's whole role policy. A verb that isn't listed doesn't exist for the avatar; each
 * listed verb accepts only its own args and builds its method's params from them.
 */
export const AVATAR_VERBS = [
  ...AVATAR_READ_VERBS,
  ...START_WORK_VERBS,
  ...STEER_VERBS,
  ...REMOVE_AND_MERGE_VERBS,
  ...IN_HOST_VERBS
] as const satisfies readonly AvatarVerb[]

export type AvatarVerbName = (typeof AVATAR_VERBS)[number]['name']

const VERBS_BY_NAME: ReadonlyMap<string, AvatarVerb> = new Map(
  AVATAR_VERBS.map((verb) => [verb.name, verb])
)

/** The catalog verb with this name, or undefined: anything else doesn't exist for the avatar. */
export function findAvatarVerb(name: string): AvatarVerb | undefined {
  return VERBS_BY_NAME.get(name)
}
