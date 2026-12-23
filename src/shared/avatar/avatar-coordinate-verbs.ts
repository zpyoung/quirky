import { z } from 'zod'
import {
  AvatarWatcherOwnerFenceArgs,
  NonEmpty,
  localWatcherTarget,
  routedMethods
} from './avatar-verb-arg-schemas'
import { rpcVerb, targetOf } from './avatar-verb-definition'

function withOp<const O extends string>(op: O) {
  return { op: z.literal(op) } as const
}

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

/** Verbs that run an orchestration run, a watcher or an automation. */
export const AVATAR_COORDINATE_VERBS = [
  rpcVerb({
    name: 'orchestration.run',
    summary:
      'Manage tasks, gates and workers in an existing terminal-coordinator Run. For Workstreams or Pipelines, discover their actions with plugins.listActions instead.',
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
