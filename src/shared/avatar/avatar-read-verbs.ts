import { PluginReadExportParams } from '../rpc-contract/plugins-params'
import { z } from 'zod'
import { HOSTED_REVIEW_FAILURE_MAX_LINES } from '../rpc-contract/hosted-review-verb-params'
import { AVATAR_LOG_READ_LIMIT_MAX } from './avatar-types'
import { inHostVerb, rpcVerb, targetOf } from './avatar-verb-definition'
import {
  AutomationArgs,
  LoopArgs,
  NoArgs,
  NonEmpty,
  WatcherArgs,
  WorkstreamArgs,
  WorktreeArgs,
  localWatcherTarget,
  noParams
} from './avatar-verb-arg-schemas'

/** Verbs that only read. Each `checkable` one records what it saw, so a claim about it can carry a chip. */
export const AVATAR_READ_VERBS = [
  rpcVerb({
    name: 'plugins.listActions',
    method: 'plugins.listActions',
    summary: 'List available plugin actions and input schemas in the selected project',
    keywords: ['plugins', 'actions', 'tools'],
    effect: 'read',
    args: NoArgs,
    toParams: noParams
  }),
  rpcVerb({
    name: 'plugins.listExports',
    method: 'plugins.listExports',
    summary: 'List the plugin tools currently shared with Avatar in this project',
    keywords: ['plugins', 'tools'],
    effect: 'read',
    args: NoArgs,
    toParams: noParams
  }),
  rpcVerb({
    name: 'plugins.readExport',
    method: 'plugins.readExport',
    summary: 'Read a versioned plugin export approved for Avatar in this project',
    keywords: ['reminders', 'follow-ups'],
    effect: 'read',
    args: PluginReadExportParams,
    toParams: (args) => args
  }),
  rpcVerb({
    name: 'status.get',
    tier: 'core',
    method: 'status.get',
    summary: 'Show app/runtime/graph readiness',
    effect: 'read',
    args: NoArgs,
    toParams: noParams
  }),
  rpcVerb({
    name: 'repo.list',
    keywords: ['repositories', 'projects', 'repos registered'],
    method: 'repo.list',
    summary: 'List repos registered in Quirky',
    effect: 'read',
    args: NoArgs,
    toParams: noParams
  }),
  rpcVerb({
    name: 'project.list',
    keywords: ['durable projects', 'project groups'],
    method: 'project.list',
    summary: 'List durable projects known to Quirky',
    effect: 'read',
    args: NoArgs,
    toParams: noParams
  }),
  rpcVerb({
    name: 'worktree.list',
    tier: 'core',
    method: 'worktree.list',
    summary: 'List Quirky-managed worktrees',
    effect: 'read',
    args: z
      .object({ repo: NonEmpty.optional(), limit: z.number().int().min(1).max(500).optional() })
      .strict(),
    toParams: (args) => ({ repo: args.repo, limit: args.limit })
  }),
  rpcVerb({
    name: 'worktree.show',
    tier: 'core',
    method: 'worktree.show',
    summary: 'Show one worktree',
    effect: 'read',
    checkable: true,
    args: WorktreeArgs,
    toParams: (args) => ({ worktree: args.worktree }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  }),
  rpcVerb({
    name: 'git.status',
    keywords: ['uncommitted', 'dirty', 'changed files', 'branch state', 'ahead behind'],
    method: 'git.status',
    summary: "Show a worktree's git status",
    effect: 'read',
    args: WorktreeArgs,
    toParams: (args) => ({ worktree: args.worktree }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  }),
  rpcVerb({
    name: 'workstream.list',
    tier: 'core',
    method: 'workstream.list',
    summary: 'List workstreams',
    effect: 'read',
    args: z.object({ archived: z.boolean().optional(), query: z.string().optional() }).strict(),
    toParams: (args) => ({ archived: args.archived, query: args.query })
  }),
  rpcVerb({
    name: 'workstream.get',
    tier: 'core',
    method: 'workstream.get',
    summary: 'Show a workstream: members, todos, worker usage, and recent activity',
    effect: 'read',
    checkable: true,
    args: WorkstreamArgs,
    toParams: (args) => ({ id: args.id }),
    target: (args, hostId) => targetOf('workstream', args.id, hostId)
  }),
  rpcVerb({
    name: 'workstream.decisionList',
    keywords: ['decisions', 'standing rules', 'pending decisions', 'liaison'],
    method: 'workstream.decisionList',
    summary: 'List the decisions and standing rules of the workstream',
    effect: 'read',
    args: z
      .object({
        id: NonEmpty,
        state: z.enum(['awaiting-liaison', 'waiting-on-you', 'settled']).optional()
      })
      .strict(),
    toParams: (args) => ({ id: args.id, state: args.state }),
    target: (args, hostId) => targetOf('workstream', args.id, hostId)
  }),
  rpcVerb({
    name: 'loops:list',
    keywords: ['loops', 'running loops', 'iterations'],
    method: 'loops:list',
    summary: 'List loops',
    effect: 'read',
    args: z.object({ worktreeId: NonEmpty.optional() }).strict(),
    toParams: (args) => (args.worktreeId === undefined ? {} : { worktreeId: args.worktreeId })
  }),
  rpcVerb({
    name: 'loops:get',
    keywords: ['loop details', 'pause reason', 'loop status'],
    method: 'loops:get',
    summary: 'Show a loop, its pause reason, and recent iterations',
    effect: 'read',
    checkable: true,
    args: LoopArgs,
    toParams: (args) => ({ loopId: args.loopId }),
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'loops:iterations',
    keywords: ['loop history', 'iteration results'],
    method: 'loops:iterations',
    summary: "List a loop's iterations, newest last",
    effect: 'read',
    args: z
      .object({ loopId: NonEmpty, limit: z.number().int().min(1).max(200).optional() })
      .strict(),
    toParams: (args) =>
      args.limit === undefined
        ? { loopId: args.loopId }
        : { loopId: args.loopId, limit: args.limit },
    target: (args, hostId) => targetOf('loop', args.loopId, hostId)
  }),
  rpcVerb({
    name: 'heimdall:list',
    keywords: ['watchers', 'heimdall', 'objectives', 'fleet'],
    method: 'heimdall:list',
    summary: 'List Heimdall watchers',
    effect: 'read',
    args: NoArgs,
    toParams: () => ({})
  }),
  rpcVerb({
    name: 'heimdall:detail',
    keywords: ['watcher details', 'traces', 'workers', 'ledger'],
    method: 'heimdall:detail',
    summary: 'Show a watcher, its ledger, traces, and workers',
    effect: 'read',
    checkable: true,
    args: WatcherArgs,
    toParams: (args) => localWatcherTarget(args.watcherId),
    target: (args, hostId) => targetOf('watcher', args.watcherId, hostId)
  }),
  rpcVerb({
    name: 'heimdall:objectiveDetail',
    keywords: ['objective plan', 'progress', 'objective watcher'],
    method: 'heimdall:objectiveDetail',
    summary: 'Show an objective watcher plan and progress',
    effect: 'read',
    args: WatcherArgs,
    toParams: (args) => localWatcherTarget(args.watcherId),
    target: (args, hostId) => targetOf('watcher', args.watcherId, hostId)
  }),
  rpcVerb({
    name: 'heimdall:ledger',
    keywords: ['watcher ledger', 'approvals', 'history'],
    method: 'heimdall:ledger',
    summary: "Show a watcher's ledger",
    effect: 'read',
    args: WatcherArgs,
    toParams: (args) => ({ watcherId: args.watcherId }),
    target: (args, hostId) => targetOf('watcher', args.watcherId, hostId)
  }),
  rpcVerb({
    name: 'automation.list',
    keywords: ['automations', 'schedules', 'scheduled jobs'],
    method: 'automation.list',
    summary: 'List scheduled Quirky automations',
    effect: 'read',
    args: NoArgs,
    toParams: () => ({})
  }),
  rpcVerb({
    name: 'automation.show',
    keywords: ['automation details', 'schedule', 'rrule'],
    method: 'automation.show',
    summary: 'Show one Quirky automation',
    effect: 'read',
    args: AutomationArgs,
    toParams: (args) => ({ id: args.id }),
    target: (args, hostId) => targetOf('automation', args.id, hostId)
  }),
  rpcVerb({
    name: 'ask.snapshot',
    tier: 'core',
    method: 'ask.snapshot',
    summary: 'List the questions agents are waiting on you to answer',
    effect: 'read',
    args: z.object({ paneKey: NonEmpty.optional() }).strict(),
    toParams: (args) => (args.paneKey === undefined ? {} : { paneKey: args.paneKey })
  }),
  rpcVerb({
    name: 'hostedReview.forBranch',
    keywords: ['pull request', 'merge request', 'pr for branch'],
    method: 'hostedReview.forBranch',
    summary: 'Find the pull request or merge request for a branch',
    effect: 'read',
    checkable: true,
    args: z.object({ repo: NonEmpty, branch: NonEmpty }).strict(),
    toParams: (args) => ({ repo: args.repo, branch: args.branch }),
    target: (args, hostId) => targetOf('repo', args.repo, hostId, args.repo)
  }),
  rpcVerb({
    name: 'hostedReview.show',
    keywords: ['pull request', 'merge request', 'pr status', 'review'],
    method: 'hostedReview.show',
    summary: "Show a worktree's PR or MR, read fresh from GitHub or GitLab",
    effect: 'read',
    checkable: true,
    args: WorktreeArgs,
    toParams: (args) => ({ worktree: args.worktree }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  }),
  rpcVerb({
    name: 'hostedReview.checks',
    keywords: ['ci', 'checks', 'merge verdict', 'mergeable'],
    method: 'hostedReview.checks',
    summary: "List a review's checks on its current head and the provider's merge verdict",
    effect: 'read',
    checkable: true,
    args: WorktreeArgs,
    toParams: (args) => ({ worktree: args.worktree }),
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  }),
  rpcVerb({
    name: 'hostedReview.failures',
    keywords: ['failing ci', 'failed jobs', 'build logs', 'test failures'],
    method: 'hostedReview.failures',
    summary: 'Show the failing CI jobs on the review head with the tail of each log',
    effect: 'read',
    checkable: true,
    args: z
      .object({
        worktree: NonEmpty,
        maxLines: z.number().int().min(1).max(HOSTED_REVIEW_FAILURE_MAX_LINES).optional()
      })
      .strict(),
    toParams: (args) =>
      args.maxLines === undefined
        ? { worktree: args.worktree }
        : { worktree: args.worktree, maxLines: args.maxLines },
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  }),
  rpcVerb({
    name: 'avatar.log',
    keywords: ['avatar history', 'actions taken', 'refusals', 'audit'],
    method: 'avatar.log',
    summary: "Read the avatar's durable log",
    effect: 'read',
    args: z
      .object({
        since: z.number().optional(),
        limit: z.number().int().min(1).max(AVATAR_LOG_READ_LIMIT_MAX).optional()
      })
      .strict(),
    toParams: (args) => ({ since: args.since, limit: args.limit })
  }),
  inHostVerb({
    name: 'verbs.find',
    summary:
      'Find the verbs outside the core set that fit a need, with their args and when they hold',
    effect: 'read',
    tier: 'core',
    args: z.object({ need: NonEmpty, limit: z.number().int().min(1).max(15).optional() }).strict()
  }),
  inHostVerb({
    name: 'avatar.check',
    summary: 'Dry-run a call: would it hold, and under which rule',
    effect: 'read',
    tier: 'core',
    args: z.object({ verb: NonEmpty, args: z.unknown(), host: NonEmpty.optional() }).strict()
  }),
  rpcVerb({
    name: 'avatar.rules',
    method: 'avatar.rules',
    summary: "List the avatar's rules and each workstream's standing rules",
    effect: 'read',
    tier: 'core',
    checkable: true,
    keywords: ['rules', 'directives', 'standing rules', 'what am I allowed'],
    args: NoArgs,
    toParams: noParams
  })
] as const
