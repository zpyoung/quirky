import { z } from 'zod'
import { isPluginAgentId } from '../plugins/plugin-agent-id'
import { PluginRunActionParams } from '../rpc-contract/plugins-params'
import { BOT_ONLY_RULE_VERBS } from '../bots/bot-rule-verbs'
import { LoopPresetSchema } from '../fork-loops/loop-types'
import { avatarTargetSchema, ruleScopeSchema } from './avatar-schema'
import {
  ACTION_RULE_EFFECT_VALUES,
  AVATAR_COVERABLE_KIND_VALUES,
  AVATAR_RULE_KIND_VALUES
} from './avatar-types'
import { AVATAR_AGENT_VERBS } from './avatar-agent-verbs'
import { AVATAR_ANSWER_VERBS } from './avatar-answer-verbs'
import { AVATAR_BOT_VERBS } from './avatar-bot-verbs'
import { AVATAR_COORDINATE_VERBS } from './avatar-coordinate-verbs'
import { AVATAR_RULE_CONDITION_VALUES, LIFTABLE, REMOVAL_CONDITIONS } from './avatar-floor-lifting'
import { AVATAR_HOUSEKEEPING_VERBS } from './avatar-housekeeping-verbs'
import { AVATAR_LANDING_VERBS } from './avatar-landing-verbs'
import { AVATAR_LOOKUP_READ_VERBS } from './avatar-lookup-read-verbs'
import { AVATAR_READ_VERBS } from './avatar-read-verbs'
import { inHostVerb, rpcVerb, targetOf, type AvatarVerb } from './avatar-verb-definition'
import {
  AVATAR_HEIMDALL_COMMAND_KINDS,
  AgentIdArg,
  AskBeforeCommands,
  AutomationArgs,
  AvatarAnswerArgs,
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
  heimdallEnrollCommands,
  heimdallEnrollParams,
  localWatcherTarget,
  loopDoneCommands
} from './avatar-verb-arg-schemas'

const START_WORK_VERBS = [
  rpcVerb({
    name: 'worktree.create',
    tier: 'core',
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
        baseBranch: NonEmpty.optional(),
        /** An existing branch to check out, such as a pull request's head branch. */
        branch: NonEmpty.optional(),
        linkedPR: z.number().int().positive().optional(),
        permissionMode: AskBeforeCommands.arg.optional()
      })
      .strict(),
    toParams: (args) => ({
      repo: args.repo,
      name: args.name,
      displayName: args.displayName,
      baseBranch: args.baseBranch,
      startupAgent: args.agent,
      startupPrompt: args.prompt,
      ...(args.branch === undefined
        ? {}
        : { branchNameOverride: args.branch, branchIntent: 'reuse' as const }),
      ...(args.linkedPR === undefined ? {} : { linkedPR: args.linkedPR }),
      ...AskBeforeCommands.startup(args.permissionMode)
    }),
    target: (args, hostId) => targetOf('repo', args.repo, hostId, args.repo),
    prompts: (params) => (params.startupPrompt === undefined ? [] : [params.startupPrompt])
  }),
  rpcVerb({
    name: 'agent.launch',
    tier: 'core',
    method: 'agent.launch',
    summary:
      'Start an agent in an existing workspace, as a chat or a terminal. Use agent.available for registered chat agent IDs; plugin agents default to chat.',
    effect: 'mutate',
    startsWork: true,
    args: z
      .object({
        worktree: NonEmpty,
        agent: AgentIdArg,
        engine: AgentIdArg.optional(),
        surface: z.enum(['chat', 'terminal']).optional(),
        prompt: PromptArg,
        permissionMode: AskBeforeCommands.arg.optional()
      })
      .strict(),
    toParams: (args) => ({
      agent: args.agent,
      ...(args.engine === undefined ? {} : { engine: args.engine }),
      ...(args.surface === undefined
        ? isPluginAgentId(args.agent)
          ? { surface: 'chat' as const }
          : {}
        : { surface: args.surface }),
      target: { kind: 'existing' as const, worktree: args.worktree },
      prompt: { text: args.prompt, delivery: 'submit' as const },
      ...AskBeforeCommands.session(args.permissionMode),
      presentation: 'background' as const
    }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId),
    prompts: (params) => [params.prompt.text]
  }),
  rpcVerb({
    name: 'loops:create',
    tier: 'core',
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
    keywords: ['watch', 'watcher', 'enroll', 'heimdall', 'babysit review', 'objective'],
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
    keywords: ['schedule', 'scheduled task', 'recurring', 'cron', 'new automation'],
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
    keywords: ['run automation', 'trigger automation', 'fire now', 'run schedule now'],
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
    tier: 'core',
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
    tier: 'core',
    method: 'loops:resume',
    summary: 'Resume a paused loop, optionally granting more iterations',
    effect: 'mutate',
    args: LoopArgs,
    toParams: (args) => ({ loopId: args.loopId }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'loops:stop',
    tier: 'core',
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
    tier: 'core',
    method: 'loops:steer',
    summary: 'Add a note to the next iteration prompt',
    effect: 'mutate',
    args: z.object({ loopId: NonEmpty, text: PromptArg }).strict(),
    toParams: (args) => ({ loopId: args.loopId, text: args.text }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'loops:edit',
    keywords: ['edit loop', 'change loop prompt', 'loop caps', 'loop done signal'],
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
    keywords: [
      'edit automation',
      'change schedule',
      'reschedule',
      'enable automation',
      'disable automation'
    ],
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
    tier: 'core',
    method: 'heimdall:command',
    summary:
      'Pause, resume, disarm, re-budget or re-cap a Heimdall watcher, or stop one of its workers',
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
    destructive: (params) => params.command.kind === 'disarm',
    stopsWork: (params) => HEIMDALL_STOPPING_KINDS.has(params.command.kind)
  })
] as const

// shell metacharacters that would let one approved pattern cover a different command
const COMPOUND_COMMAND = /;|&&|\|\||\||\$\(|`|<|>|\n|\r/

const IN_HOST_VERBS = [
  inHostVerb({
    name: 'avatar_settle',
    tier: 'core',
    summary:
      'Settle an inbox item under a confirmed rule, citing the rule. For a CLI ask card with several questions, supply answer.answers keyed by question id plus answer.skipped for skipped ids; read ask.snapshot on the item’s host for question ids and option values. Single questions also accept answer.optionId or answer.text. For a terminal prose question, use its wake report’s itemId and expectedQuestionDigest with answer.text; tool and trust prompts stay in the terminal. A go-ahead covered by a confirmed rule does not need the user to answer its card',
    effect: 'mutate',
    args: z
      .object({
        itemId: NonEmpty,
        ruleId: NonEmpty,
        answer: AvatarAnswerArgs,
        expectedQuestionDigest: NonEmpty.optional()
      })
      .strict()
  }),
  inHostVerb({
    name: 'avatar_pass',
    tier: 'core',
    summary:
      'Pass unanswered questions and decisions to the user in one batch, never status updates',
    effect: 'mutate',
    args: z
      .object({ itemIds: z.array(NonEmpty).min(1), summary: z.string().min(1).optional() })
      .strict()
  }),
  inHostVerb({
    name: 'avatar_rule_add',
    tier: 'core',
    summary:
      'Record a standing rule the user stated, with its scope. A judgment rule settles only the item kinds it covers: name them, or the item it came from. An allowFloor rule lifts only the holds its verb lists; on heimdall:command it covers disarm',
    effect: 'mutate',
    args: z
      .object({
        text: z.string().trim().min(1).max(2000),
        kind: z.enum(AVATAR_RULE_KIND_VALUES),
        action: z
          .object({
            verb: NonEmpty,
            effect: z.enum(ACTION_RULE_EFFECT_VALUES),
            pattern: z
              .object({ kind: z.enum(['command', 'tool']), value: NonEmpty })
              .strict()
              .optional(),
            condition: z.enum(AVATAR_RULE_CONDITION_VALUES).optional()
          })
          .strict()
          .optional(),
        scope: ruleScopeSchema,
        itemId: NonEmpty.optional(),
        coversKinds: z
          .array(z.enum(AVATAR_COVERABLE_KIND_VALUES))
          .min(1)
          .max(AVATAR_COVERABLE_KIND_VALUES.length)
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
      .refine(
        (rule) =>
          rule.action === undefined ||
          VERBS_BY_NAME.has(rule.action.verb) ||
          (rule.scope.kind === 'bot' && Object.hasOwn(BOT_ONLY_RULE_VERBS, rule.action.verb)),
        {
          message: 'An action rule must name a catalog verb; bot-only verbs need bot scope'
        }
      )
      .refine(({ action }) => action?.verb !== 'bot_gmail_send' || action.effect !== 'allow', {
        message: 'Create Gmail sending permissions in Bot settings to confirm the exact recipient'
      })
      .refine((rule) => rule.action?.verb !== 'settings.set', {
        message: 'settings.set always holds for the user; no rule can cover it'
      })
      .refine(
        (rule) => rule.action?.effect !== 'allowFloor' || Object.hasOwn(LIFTABLE, rule.action.verb),
        { message: 'allowFloor applies only to a verb whose hold a rule may lift' }
      )
      .refine(
        (rule) =>
          (rule.action?.pattern !== undefined) ===
          (rule.action?.verb === 'approval.respond' && rule.action.effect === 'allowFloor'),
        {
          message:
            'An approval.respond allowFloor rule needs a pattern, and no other rule takes one'
        }
      )
      .refine((rule) => !COMPOUND_COMMAND.test(rule.action?.pattern?.value ?? ''), {
        message: 'A pattern is one command or one tool name, never a compound command'
      })
      .refine(
        (rule) => {
          const { action } = rule
          if (action?.condition === undefined) {
            return true
          }
          return (
            action.effect === 'allowFloor' &&
            (REMOVAL_CONDITIONS[action.verb] ?? []).includes(action.condition)
          )
        },
        {
          message:
            "A condition applies only to a removal verb's allowFloor rule, and must be one it lists"
        }
      )
  }),
  inHostVerb({
    name: 'avatar_rule_remove',
    keywords: ['forget rule', 'delete rule', 'remove rule', 'drop rule'],
    summary: 'Remove a rule the user asked to forget',
    effect: 'mutate',
    args: z.object({ ruleId: NonEmpty }).strict()
  }),
  inHostVerb({
    name: 'avatar_directive',
    tier: 'core',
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
  ...AVATAR_READ_VERBS.map((verb) =>
    verb.name === 'plugins.listActions'
      ? {
          ...verb,
          summary:
            'Discover plugin actions and input schemas to create, start or steer workstreams and pipelines in the selected project; use plugins.runAction to run a listed action',
          keywords: [...verb.keywords, 'workstream', 'workstreams', 'pipeline', 'pipelines']
        }
      : verb
  ),
  ...AVATAR_LOOKUP_READ_VERBS,
  ...AVATAR_AGENT_VERBS,
  ...AVATAR_ANSWER_VERBS,
  ...START_WORK_VERBS,
  ...STEER_VERBS,
  ...AVATAR_LANDING_VERBS,
  ...AVATAR_COORDINATE_VERBS,
  ...AVATAR_HOUSEKEEPING_VERBS,
  rpcVerb({
    name: 'plugins.runAction',
    method: 'plugins.runAction',
    summary: 'Run a project action from plugins.listActions with the listed generation and inputs',
    keywords: ['plugins', 'actions', 'tools'],
    effect: 'mutate',
    authority: 'scoped',
    args: PluginRunActionParams,
    toParams: (args) => args
  }),
  ...IN_HOST_VERBS,
  ...AVATAR_BOT_VERBS
] as const satisfies readonly AvatarVerb[]

export type AvatarVerbName = (typeof AVATAR_VERBS)[number]['name']

const VERBS_BY_NAME: ReadonlyMap<string, AvatarVerb> = new Map(
  AVATAR_VERBS.map((verb) => [verb.name, verb])
)

/** The catalog verb with this name, or undefined: anything else doesn't exist for the avatar. */
export function findAvatarVerb(name: string): AvatarVerb | undefined {
  return VERBS_BY_NAME.get(name)
}
