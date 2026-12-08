import { z } from 'zod'
import { AiVaultSearchFiltersSchema } from '../ai-vault-search-contract'
import { SESSION_SEARCH_LIMIT_MAX } from '../ai-vault-search-limit'
import { HOSTED_REVIEW_FAILURE_MAX_LINES } from '../rpc-contract/hosted-review-verb-params'
import { IssueListQuerySchema, IssueRefSchema } from '../rpc-contract/issues-params'
import { VALID_FILTERS as JIRA_LIST_FILTERS } from '../rpc-contract/jira-params'
import { NotificationGetMissedSinceParams } from '../rpc-contract/notifications-params'
import { WorkerListParams } from '../rpc-contract/orchestration-worker-release-schemas-params'
import { RunListParams } from '../rpc-contract/orchestration-runs-params'
import {
  AVATAR_LOG_READ_LIMIT_MAX,
  AVATAR_RULE_KIND_VALUES,
  RULE_SCOPE_KIND_VALUES
} from './avatar-types'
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
  noParams,
  routedMethods
} from './avatar-verb-arg-schemas'

const ORCHESTRATION_READ_METHODS = {
  runs: 'orchestration.runList',
  run: 'orchestration.runShow',
  tasks: 'orchestration.taskList',
  gates: 'orchestration.gateList',
  workers: 'orchestration.workerList'
} as const

const OrchestrationReadArgs = z.discriminatedUnion('op', [
  RunListParams.extend({ op: z.literal('runs') }).strict(),
  z.object({ op: z.literal('run'), id: NonEmpty }).strict(),
  z
    .object({
      op: z.literal('tasks'),
      status: z
        .enum(['pending', 'ready', 'dispatched', 'completed', 'failed', 'blocked'])
        .optional(),
      ready: z.boolean().optional(),
      brief: z.boolean().optional(),
      run: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      op: z.literal('gates'),
      task: NonEmpty.optional(),
      status: z.enum(['pending', 'resolved', 'timeout']).optional(),
      run: NonEmpty.optional()
    })
    .strict(),
  WorkerListParams.extend({ op: z.literal('workers') }).strict()
])

const TRACKER_READ_METHODS = {
  'jira-issue': 'jira.getIssue',
  'jira-list': 'jira.listIssues',
  'jira-search': 'jira.searchIssues',
  'linear-issue': 'linear.issueContext',
  'linear-list': 'linear.agentIssueList',
  'linear-search': 'linear.agentSearchIssues'
} as const

const TrackerLimit = z.number().int().min(1).max(100).optional()

const TrackerReadArgs = z.discriminatedUnion('op', [
  z.object({ op: z.literal('jira-issue'), key: NonEmpty, siteId: NonEmpty.optional() }).strict(),
  z
    .object({
      op: z.literal('jira-list'),
      filter: z.enum(JIRA_LIST_FILTERS).optional(),
      limit: TrackerLimit,
      siteId: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      op: z.literal('jira-search'),
      jql: NonEmpty,
      limit: TrackerLimit,
      siteId: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      op: z.literal('linear-issue'),
      input: NonEmpty,
      workspaceId: NonEmpty.optional(),
      depth: z.number().int().min(0).max(5).optional(),
      comments: z.boolean().optional(),
      children: z.boolean().optional(),
      attachments: z.boolean().optional(),
      relations: z.boolean().optional()
    })
    .strict(),
  z
    .object({
      op: z.literal('linear-list'),
      filter: z.enum(['assigned', 'created', 'all', 'completed', 'open']).optional(),
      teamInput: NonEmpty.optional(),
      limit: TrackerLimit,
      workspaceId: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      op: z.literal('linear-search'),
      query: NonEmpty,
      limit: TrackerLimit,
      workspaceId: NonEmpty.optional()
    })
    .strict()
])

/** Verbs that only read. Each `checkable` one records what it saw, so a claim about it can carry a chip. */
export const AVATAR_READ_VERBS = [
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
  rpcVerb({
    name: 'orchestration.read',
    summary: 'Read orchestration runs, tasks, gates and supervised workers',
    effect: 'read',
    keywords: [
      'runs',
      'tasks',
      'gates',
      'workers',
      'dispatch',
      'orchestration',
      'fleet',
      'pending gate'
    ],
    args: OrchestrationReadArgs,
    methods: routedMethods(ORCHESTRATION_READ_METHODS),
    routes: ({ op, ...params }) => ({ method: ORCHESTRATION_READ_METHODS[op], params })
  }),
  rpcVerb({
    name: 'automation.runs',
    method: 'automation.runs',
    summary: 'List automation run history',
    effect: 'read',
    keywords: ['history', 'last run', 'did the automation run', 'schedule results'],
    args: z
      .object({
        automationId: NonEmpty.optional(),
        limit: z.number().int().min(1).max(200).optional(),
        cursor: NonEmpty.optional()
      })
      .strict(),
    toParams: (args) => ({
      automationId: args.automationId,
      limit: args.limit,
      cursor: args.cursor
    }),
    target: (args, hostId) =>
      args.automationId === undefined ? null : targetOf('automation', args.automationId, hostId)
  }),
  rpcVerb({
    name: 'issue.list',
    method: 'issues.list',
    summary: 'List issues in a project, workspace or group',
    effect: 'read',
    keywords: ['issues', 'bugs', 'backlog', 'triage', 'open issues', 'tickets', 'next issue'],
    args: IssueListQuerySchema.strict(),
    toParams: (args) => args
  }),
  rpcVerb({
    name: 'issue.show',
    method: 'issues.get',
    summary: 'Show an issue with its activity',
    effect: 'read',
    keywords: ['issue details', 'ticket', 'bug details', 'issue activity'],
    args: IssueRefSchema.strict(),
    toParams: (args) => args
  }),
  rpcVerb({
    name: 'tag.list',
    method: 'worktreeTag.list',
    summary: 'List workspace tags and their colors',
    effect: 'read',
    keywords: ['tags', 'labels', 'colors'],
    args: NoArgs,
    toParams: noParams
  }),
  rpcVerb({
    name: 'notification.list',
    method: 'notifications.getMissedSince',
    summary: 'List notifications raised after a sequence number',
    effect: 'read',
    keywords: ['missed', 'alerts', 'what happened', 'unread notifications'],
    args: NotificationGetMissedSinceParams.omit({ deliveredPushes: true }).strict(),
    toParams: (args) => args
  }),
  rpcVerb({
    name: 'session.search',
    method: 'aiVault.searchSessions',
    summary: 'Search the full text of agent sessions indexed on a host',
    effect: 'read',
    keywords: [
      'find a conversation',
      'past chat',
      'history search',
      'previous session',
      'transcript search'
    ],
    args: z
      .object({
        query: NonEmpty,
        scope: z.enum(['conversation', 'all']).optional(),
        filters: AiVaultSearchFiltersSchema.optional(),
        limit: z.number().int().min(1).max(SESSION_SEARCH_LIMIT_MAX).optional(),
        cursor: NonEmpty.optional()
      })
      .strict(),
    toParams: (args) => args
  }),
  rpcVerb({
    name: 'settings.get',
    method: 'settings.get',
    summary: 'Read the client settings',
    effect: 'read',
    keywords: ['preferences', 'configuration', 'current settings'],
    args: NoArgs,
    toParams: noParams
  }),
  rpcVerb({
    name: 'tracker.read',
    summary: 'Read Jira and Linear issues: one issue, a list, or a search',
    effect: 'read',
    keywords: ['jira', 'linear', 'ticket', 'tracker', 'jql', 'issue context', 'assigned to me'],
    args: TrackerReadArgs,
    methods: routedMethods(TRACKER_READ_METHODS),
    routes: (args): { method: string; params: Record<string, unknown> } => {
      switch (args.op) {
        case 'jira-issue':
          return {
            method: TRACKER_READ_METHODS[args.op],
            params: { key: args.key, siteId: args.siteId }
          }
        case 'jira-list':
          return {
            method: TRACKER_READ_METHODS[args.op],
            params: { filter: args.filter, limit: args.limit, siteId: args.siteId }
          }
        case 'jira-search':
          return {
            method: TRACKER_READ_METHODS[args.op],
            params: { jql: args.jql, limit: args.limit, siteId: args.siteId }
          }
        case 'linear-issue':
          return {
            method: TRACKER_READ_METHODS[args.op],
            params: {
              input: args.input,
              workspaceId: args.workspaceId,
              include: {
                comments: args.comments ?? false,
                children: args.children ?? false,
                attachments: args.attachments ?? false,
                relations: args.relations ?? false,
                activity: false
              },
              depth: args.depth ?? 0
            }
          }
        case 'linear-list':
          return {
            method: TRACKER_READ_METHODS[args.op],
            params: {
              filter: args.filter,
              teamInput: args.teamInput,
              limit: args.limit,
              workspaceId: args.workspaceId
            }
          }
        case 'linear-search':
          return {
            method: TRACKER_READ_METHODS[args.op],
            params: { query: args.query, limit: args.limit, workspaceId: args.workspaceId }
          }
      }
    }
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
    name: 'avatar.rules',
    summary: 'List the active rules and directives, with each rule pattern and condition',
    effect: 'read',
    tier: 'core',
    args: z
      .object({
        scope: z
          .object({ kind: z.enum(RULE_SCOPE_KIND_VALUES), id: z.string().nullable() })
          .strict()
          .optional(),
        verb: NonEmpty.optional(),
        kind: z.enum(AVATAR_RULE_KIND_VALUES).optional()
      })
      .strict()
  }),
  inHostVerb({
    name: 'avatar.check',
    summary: 'Dry-run a call: would it hold, and under which rule',
    effect: 'read',
    tier: 'core',
    args: z.object({ verb: NonEmpty, args: z.unknown(), host: NonEmpty.optional() }).strict()
  })
] as const
