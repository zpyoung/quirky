import { z } from 'zod'
import { AiVaultSearchFiltersSchema } from '../ai-vault-search-contract'
import { SESSION_SEARCH_LIMIT_MAX } from '../ai-vault-search-limit'
import { VALID_FILTERS as JIRA_LIST_FILTERS } from '../rpc-contract/jira-params'
import { PluginRunActionParams } from '../rpc-contract/plugins-params'
import { NotificationGetMissedSinceParams } from '../rpc-contract/notifications-params'
import { WorkerListParams } from '../rpc-contract/orchestration-worker-release-schemas-params'
import { RunListParams } from '../rpc-contract/orchestration-runs-params'
import { rpcVerb, targetOf } from './avatar-verb-definition'
import { NoArgs, NonEmpty, noParams, routedMethods } from './avatar-verb-arg-schemas'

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

const MergedSince = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2}))?$/, {
    message: 'mergedSince is a date or a time with its offset, like 2026-12-24T09:00:00-06:00.'
  })

function githubReviewQuery(args: { state?: 'open' | 'merged'; mergedSince?: string }): string {
  if (args.state !== 'merged') {
    return 'is:pr is:open'
  }
  return args.mergedSince === undefined
    ? 'is:pr is:merged'
    : `is:pr is:merged merged:>=${args.mergedSince}`
}

const TRACKER_READ_METHODS = {
  'quirky-issue': 'plugins.runAction',
  'jira-issue': 'jira.getIssue',
  'jira-list': 'jira.listIssues',
  'jira-search': 'jira.searchIssues',
  'linear-issue': 'linear.issueContext',
  'linear-list': 'linear.agentIssueList',
  'linear-search': 'linear.agentSearchIssues'
} as const

const TrackerLimit = z.number().int().min(1).max(100).optional()

const TrackerReadArgs = z.discriminatedUnion('op', [
  PluginRunActionParams.pick({ pluginKey: true, projectKey: true, generation: true })
    .extend({ op: z.literal('quirky-issue'), id: NonEmpty })
    .strict(),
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

/** Reads outside the core set: orchestration, automations, tags, notifications, sessions, settings and trackers. */
export const AVATAR_LOOKUP_READ_VERBS = [
  rpcVerb({
    name: 'hostedReview.list',
    summary:
      'List open PRs or MRs in a repo, or with state merged the merged ones and their mergedAt, whoever merged them, including reviews with no Quirky worktree. A full page may have more; an error means that host could not answer, not that nothing merged. GitHub search covers at most 1000 results',
    effect: 'read',
    keywords: [
      'open pull requests',
      'open merge requests',
      'ready for review',
      'finished',
      'checks',
      'what needs me',
      'merged',
      'what changed since',
      'merged by an agent'
    ],
    args: z
      .object({
        repo: NonEmpty,
        provider: z.enum(['github', 'gitlab']),
        repoHostId: NonEmpty.optional(),
        state: z.enum(['open', 'merged']).optional(),
        mergedSince: MergedSince.optional(),
        page: z.number().int().min(1).max(10_000).optional(),
        limit: z.number().int().min(1).max(50).optional()
      })
      .strict()
      .refine(
        (args) => args.provider !== 'github' || (args.page ?? 1) * (args.limit ?? 20) <= 1000,
        { message: 'GitHub search covers only the first 1000 reviews; later results are unknown.' }
      )
      .refine((args) => args.mergedSince === undefined || args.state === 'merged', {
        message: 'mergedSince needs state merged.'
      })
      .refine((args) => args.mergedSince === undefined || args.provider === 'github', {
        message:
          'GitLab cannot filter by merge time; list state merged, newest updated first, and compare each mergedAt.'
      }),
    methods: ['github.listWorkItems', 'gitlab.listMRs'],
    routes: (args): { method: string; params: Record<string, unknown> } => ({
      method: args.provider === 'github' ? 'github.listWorkItems' : 'gitlab.listMRs',
      params: {
        repo: args.repo,
        ...(args.repoHostId === undefined ? {} : { repoHostId: args.repoHostId }),
        page: args.page ?? 1,
        ...(args.provider === 'github'
          ? { query: githubReviewQuery(args), limit: args.limit ?? 20, noCache: true }
          : { state: args.state === 'merged' ? 'merged' : 'opened', perPage: args.limit ?? 20 })
      }
    }),
    target: (args, hostId) => targetOf('repo', args.repo, hostId, args.repo)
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
    summary:
      'Read Quirky, Jira and Linear issues. For Quirky’s Issues panel, use plugins.listActions on the owning host, then quirky-issue with the issue ID and the Issues plugin’s read-only show entry’s pluginKey, projectKey and generation for that workspace (project:… or folder:…). Pass the full issue text to agents, not just its ID. Jira and Linear are separate trackers.',
    effect: 'read',
    keywords: [
      'quirky',
      'issues panel',
      'built-in issues',
      'local issues',
      'jira',
      'linear',
      'ticket',
      'tracker',
      'jql',
      'issue context',
      'assigned to me'
    ],
    args: TrackerReadArgs,
    methods: routedMethods(TRACKER_READ_METHODS),
    routes: (args): { method: string; params: Record<string, unknown> } => {
      switch (args.op) {
        case 'quirky-issue':
          return {
            method: TRACKER_READ_METHODS[args.op],
            params: {
              pluginKey: args.pluginKey,
              projectKey: args.projectKey,
              generation: args.generation,
              version: 1,
              name: 'show',
              readOnly: true,
              input: { id: args.id }
            }
          }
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
  })
] as const
