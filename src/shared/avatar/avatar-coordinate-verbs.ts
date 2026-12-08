import { z } from 'zod'
import {
  workstreamDecisionPassParams,
  workstreamDecisionRequestParams,
  workstreamDirectiveParams,
  workstreamEscalateParams,
  workstreamLogParams,
  workstreamMilestoneParams,
  workstreamReportParams,
  workstreamRuleAddParams,
  workstreamRuleRemoveParams,
  workstreamSummarySetParams,
  workstreamTodoAddParams,
  workstreamTodoReorderParams,
  workstreamTodoUpdateParams
} from '../fork-workstreams/workstream-rpc-contract'
import {
  AvatarWatcherOwnerFenceArgs,
  NonEmpty,
  localWatcherTarget,
  routedMethods
} from './avatar-verb-arg-schemas'
import { rpcVerb, targetOf } from './avatar-verb-definition'

// the avatar names the workstream it acts on; only a workstream's own agents may omit it
const WorkstreamId = { id: NonEmpty } as const

function withOp<const O extends string>(op: O) {
  return { op: z.literal(op) } as const
}

const WORKSTREAM_UPDATE_METHODS = {
  'todo-add': 'workstream.todoAdd',
  'todo-update': 'workstream.todoUpdate',
  'todo-reorder': 'workstream.todoReorder',
  milestone: 'workstream.milestone',
  summary: 'workstream.summarySet',
  directive: 'workstream.directive',
  report: 'workstream.report'
} as const

const WorkstreamUpdateArgs = z.discriminatedUnion('op', [
  workstreamTodoAddParams.extend({ ...WorkstreamId, ...withOp('todo-add') }).strict(),
  workstreamTodoUpdateParams.extend({ ...WorkstreamId, ...withOp('todo-update') }).strict(),
  workstreamTodoReorderParams.extend({ ...WorkstreamId, ...withOp('todo-reorder') }).strict(),
  workstreamMilestoneParams.extend({ ...WorkstreamId, ...withOp('milestone') }).strict(),
  workstreamSummarySetParams.extend({ ...WorkstreamId, ...withOp('summary') }).strict(),
  workstreamDirectiveParams.extend({ ...WorkstreamId, ...withOp('directive') }).strict(),
  workstreamReportParams.extend({ ...WorkstreamId, ...withOp('report') }).strict()
])

const WORKSTREAM_RULE_METHODS = {
  add: 'workstream.ruleAdd',
  remove: 'workstream.ruleRemove'
} as const

const WorkstreamRuleArgs = z.discriminatedUnion('op', [
  workstreamRuleAddParams.extend({ ...WorkstreamId, ...withOp('add') }).strict(),
  workstreamRuleRemoveParams.extend({ ...WorkstreamId, ...withOp('remove') }).strict()
])

// settle, answer and the escalation answer stay with the liaison and you, so no op reaches them
const WORKSTREAM_DECISION_METHODS = {
  request: 'workstream.decisionRequest',
  pass: 'workstream.decisionPass',
  escalate: 'workstream.escalate'
} as const

const WorkstreamDecisionArgs = z.discriminatedUnion('op', [
  workstreamDecisionRequestParams.extend({ ...WorkstreamId, ...withOp('request') }).strict(),
  workstreamDecisionPassParams.extend({ ...WorkstreamId, ...withOp('pass') }).strict(),
  workstreamEscalateParams.extend({ workstreamId: NonEmpty, ...withOp('escalate') }).strict()
])

const ORCHESTRATION_RUN_METHODS = {
  'task-create': 'orchestration.taskCreate',
  'task-update': 'orchestration.taskUpdate',
  dispatch: 'orchestration.dispatch',
  'gate-create': 'orchestration.gateCreate',
  'worker-start': 'orchestration.workerStart',
  'worker-stop': 'orchestration.workerStop'
} as const

const TASK_STATUS_VALUES = [
  'pending',
  'ready',
  'dispatched',
  'completed',
  'failed',
  'blocked'
] as const

const OrchestrationRunArgs = z.discriminatedUnion('op', [
  z
    .object({
      ...withOp('task-create'),
      spec: NonEmpty,
      taskTitle: NonEmpty.optional(),
      displayName: NonEmpty.optional(),
      deps: NonEmpty.optional(),
      parent: NonEmpty.optional(),
      run: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      ...withOp('task-update'),
      id: NonEmpty,
      status: z.enum(TASK_STATUS_VALUES),
      result: z.string().optional(),
      run: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      ...withOp('dispatch'),
      task: NonEmpty,
      to: NonEmpty.optional(),
      inject: z.boolean().optional(),
      dryRun: z.boolean().optional(),
      returnPreamble: z.boolean().optional(),
      run: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      ...withOp('gate-create'),
      task: NonEmpty,
      question: NonEmpty,
      options: NonEmpty.optional(),
      run: NonEmpty.optional()
    })
    .strict(),
  z
    .object({
      ...withOp('worker-start'),
      from: NonEmpty,
      task: NonEmpty.optional(),
      spec: NonEmpty.optional(),
      taskTitle: NonEmpty.optional(),
      deps: NonEmpty.optional(),
      parent: NonEmpty.optional(),
      on: NonEmpty.optional(),
      run: NonEmpty.optional(),
      worktree: NonEmpty.optional(),
      name: NonEmpty.optional(),
      repo: NonEmpty.optional(),
      baseBranch: NonEmpty.optional(),
      displayName: NonEmpty.optional(),
      comment: NonEmpty.optional(),
      setup: z.enum(['run', 'skip', 'inherit']).optional(),
      agent: NonEmpty.max(64).optional(),
      engine: NonEmpty.max(64).optional(),
      model: NonEmpty.max(512).optional(),
      effort: NonEmpty.max(512).optional(),
      timeoutMs: z.number().int().positive().optional()
    })
    .strict()
    .refine((args) => (args.task === undefined) !== (args.spec === undefined), {
      message: 'worker-start needs exactly one of task or spec'
    }),
  z.object({ ...withOp('worker-stop'), dispatch: NonEmpty }).strict()
])

type OrchestrationRunArgs = z.infer<typeof OrchestrationRunArgs>

function workerStartTarget(args: OrchestrationRunArgs, hostId: string) {
  if (args.op !== 'worker-start') {
    return null
  }
  if (args.worktree !== undefined) {
    return targetOf('worktree', args.worktree, hostId)
  }
  return args.repo === undefined ? null : targetOf('repo', args.repo, hostId, args.repo)
}

function workstreamTarget(args: { id: string }, hostId: string) {
  return targetOf('workstream', args.id, hostId)
}

function startsWorkerOrDispatch(_params: object, method: string): boolean {
  return (
    method === ORCHESTRATION_RUN_METHODS['worker-start'] ||
    method === ORCHESTRATION_RUN_METHODS.dispatch
  )
}

/** Worker stop is the one run op whose params are only the dispatch it fences. */
function isWorkerStop(params: object): boolean {
  return 'dispatch' in params && !('task' in params)
}

/** Verbs that run a workstream, an orchestration run, a watcher or an automation. */
export const AVATAR_COORDINATE_VERBS = [
  rpcVerb({
    name: 'workstream.update',
    summary: 'Change a workstream: todos, milestones, summary, directive or report',
    effect: 'mutate',
    keywords: [
      'todo',
      'task list',
      'milestone',
      'summary',
      'directive',
      'report progress',
      'reorder todos',
      'update workstream'
    ],
    args: WorkstreamUpdateArgs,
    methods: routedMethods(WORKSTREAM_UPDATE_METHODS),
    routes: ({ op, ...params }) => ({ method: WORKSTREAM_UPDATE_METHODS[op], params }),
    target: workstreamTarget
  }),
  rpcVerb({
    name: 'workstream.rule',
    summary: "Add or remove a standing rule of a workstream's liaison",
    effect: 'mutate',
    keywords: ['standing rule', 'liaison rule', 'add rule', 'remove rule', 'workstream rule'],
    args: WorkstreamRuleArgs,
    methods: routedMethods(WORKSTREAM_RULE_METHODS),
    routes: ({ op, ...params }) => ({ method: WORKSTREAM_RULE_METHODS[op], params }),
    target: workstreamTarget
  }),
  rpcVerb({
    name: 'workstream.decision',
    summary: 'Request, pass or escalate a decision of a workstream',
    effect: 'mutate',
    keywords: ['decision', 'ask for a decision', 'pass decision', 'escalate', 'worker escalation'],
    args: WorkstreamDecisionArgs,
    methods: routedMethods(WORKSTREAM_DECISION_METHODS),
    routes: ({ op, ...params }) => ({ method: WORKSTREAM_DECISION_METHODS[op], params }),
    target: (args, hostId) =>
      targetOf('workstream', args.op === 'escalate' ? args.workstreamId : args.id, hostId)
  }),
  rpcVerb({
    name: 'workstream.log',
    method: 'workstream.log',
    summary: "Record an entry in a workstream's log",
    effect: 'mutate',
    keywords: ['log', 'note', 'record', 'journal', 'workstream log'],
    args: workstreamLogParams.extend(WorkstreamId).strict(),
    toParams: (args) => ({ id: args.id, text: args.text }),
    target: workstreamTarget
  }),
  rpcVerb({
    name: 'orchestration.run',
    summary:
      'Create tasks, dispatch work, create gates, and start or stop workers of an orchestration run',
    effect: 'mutate',
    startsWork: startsWorkerOrDispatch,
    keywords: [
      'task',
      'dispatch',
      'gate',
      'worker',
      'start worker',
      'stop worker',
      'orchestration',
      'run a task'
    ],
    args: OrchestrationRunArgs,
    methods: routedMethods(ORCHESTRATION_RUN_METHODS),
    routes: ({ op, ...params }) => ({ method: ORCHESTRATION_RUN_METHODS[op], params }),
    stopsWork: isWorkerStop,
    target: workerStartTarget
  }),
  rpcVerb({
    name: 'orchestration.abandon',
    method: 'orchestration.workerAbandon',
    summary: 'Fence a worker without claiming its process stopped',
    effect: 'mutate',
    destructive: true,
    keywords: ['abandon', 'fence worker', 'give up on worker', 'orphan', 'remove a stuck worker'],
    args: z.object({ dispatch: NonEmpty }).strict(),
    toParams: (args) => ({ dispatch: args.dispatch })
  }),
  rpcVerb({
    name: 'heimdall.remove',
    method: 'heimdall:command',
    summary: 'Permanently remove a Heimdall watcher',
    effect: 'mutate',
    destructive: true,
    keywords: ['delete watcher', 'remove a finished watcher', 'rm', 'forget watcher', 'heimdall'],
    args: z.object({ watcherId: NonEmpty, expectedOwner: AvatarWatcherOwnerFenceArgs }).strict(),
    toParams: (args) => ({
      target: localWatcherTarget(args.watcherId),
      expectedOwner: args.expectedOwner,
      command: { kind: 'delete' as const }
    }),
    target: (args, hostId) => targetOf('watcher', args.watcherId, hostId)
  }),
  rpcVerb({
    name: 'automation.remove',
    method: 'automation.delete',
    summary: 'Remove a Quirky automation and its run history',
    effect: 'mutate',
    destructive: true,
    keywords: [
      'delete automation',
      'remove a finished automation',
      'rm',
      'schedule',
      'cancel schedule'
    ],
    args: z.object({ id: NonEmpty }).strict(),
    toParams: (args) => ({ id: args.id }),
    target: (args, hostId) => targetOf('automation', args.id, hostId)
  })
] as const
