import { rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { gateCacheEntrySchema } from '../../shared/fork-workstreams/pipeline-stage-kinds-schema'
import {
  GATE_RECORD_KIND_VALUES,
  type CiGateSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { SCOPED_WORKER_OP_VALUES } from '../../shared/fork-workstreams/pipeline-stage-kinds-rpc-contract'
import { createUlid, runShellCommand, type ResolvedLocalWorkspace } from './pipeline-gate-git'
import { runGateCommands } from './pipeline-gate-commands'
import {
  addTaskWorktree,
  auditedTreeHash,
  changedBetween,
  changedPaths,
  commitAudited,
  headOf,
  isClean,
  mergeNoFf,
  removeTaskWorktree
} from './scoped-worker-git'
import { workstreamError } from './workstream-escalation-port'
import { taskGraphError } from './task-graph-model'

const MAX_COMMAND_SECONDS = 3_600
const NO_PATHSPECS: string[] = []

export type ScopedWorkerOp = (typeof SCOPED_WORKER_OP_VALUES)[number]
export type ScopedWorkerOpParams = {
  workspaceKey: string
  op: ScopedWorkerOp
  args: Record<string, unknown>
}

/** The functions each op runs, injectable so tests can see which one an op reached. */
export type ScopedWorkerPeerFunctions = {
  addTaskWorktree: typeof addTaskWorktree
  auditedTreeHash: typeof auditedTreeHash
  changedBetween: typeof changedBetween
  changedPaths: typeof changedPaths
  commitAudited: typeof commitAudited
  headOf: typeof headOf
  isClean: typeof isClean
  mergeNoFf: typeof mergeNoFf
  removeTaskWorktree: typeof removeTaskWorktree
  runShellCommand: typeof runShellCommand
  runGateCommands: typeof runGateCommands
}

export type ScopedWorkerPeerDeps = {
  userDataDir: string
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  newId?: () => string
  functions?: Partial<ScopedWorkerPeerFunctions>
}

type OpContext = {
  memberPath: string
  taskRoot: string
  fns: ScopedWorkerPeerFunctions
  newId: () => string
}

const DEFAULT_FUNCTIONS: ScopedWorkerPeerFunctions = {
  addTaskWorktree,
  auditedTreeHash,
  changedBetween,
  changedPaths,
  commitAudited,
  headOf,
  isClean,
  mergeNoFf,
  removeTaskWorktree,
  runShellCommand,
  runGateCommands
}

// a leading dash would be read by git as an option
const gitRef = z
  .string()
  .min(1)
  .refine((value) => !value.startsWith('-'), 'must not start with a dash')
const pathSegment = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
const pathArg = z.string().min(1)
const pathspec = z
  .string()
  .min(1)
  .refine((value) => !isAbsolute(value) && !value.split(/[\\/]/).includes('..'), 'must stay inside')
const seconds = z.number().positive().max(MAX_COMMAND_SECONDS)

const forkArgs = z.object({
  workstreamId: pathSegment,
  name: pathSegment,
  branch: gitRef,
  base: gitRef
})
const changedPathsArgs = z.object({
  worktreePath: pathArg.optional(),
  base: gitRef,
  to: gitRef.optional(),
  paths: z.array(pathspec).optional()
})
const worktreeArgs = z.object({ worktreePath: pathArg })
const acceptanceArgs = z.object({
  worktreePath: pathArg.optional(),
  command: z.string().min(1),
  timeoutSeconds: seconds
})
const commitArgs = z.object({
  worktreePath: pathArg,
  message: z.string().min(1),
  expectedTree: gitRef
})
const mergeArgs = z.object({ branch: gitRef })
const gateArgs = z.object({
  memberKey: z.string(),
  kind: z.enum(GATE_RECORD_KIND_VALUES),
  base: z.string(),
  commands: z.array(z.string()),
  ci: z
    .custom<CiGateSpec>(
      (value) => typeof value === 'object' && value !== null && 'workflow' in value
    )
    .nullable(),
  timeoutSeconds: seconds,
  head: z.string(),
  cache: z.record(z.string(), gateCacheEntrySchema).optional(),
  remote: z.string().optional(),
  branch: z.string().optional()
})
const cleanupArgs = z.object({ worktreePath: pathArg, branch: gitRef.nullable() })
const headArgs = z.object({
  worktreePath: pathArg.optional(),
  includeClean: z.boolean().optional()
})

function invalidArgument(reason: string, message: string) {
  return taskGraphError(reason, message, 'invalid_argument')
}

function parseArgs<T>(schema: z.ZodType<T>, args: Record<string, unknown>): T {
  const parsed = schema.safeParse(args)
  if (!parsed.success) {
    throw invalidArgument('invalid_scoped_worker_args', parsed.error.message)
  }
  return parsed.data
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** A caller-named path must lie in the member's own repo or the peer's task-worktree directory. */
function guardedPath(ctx: OpContext, raw: string): string {
  const abs = resolve(ctx.memberPath, raw)
  const taskParts = relative(ctx.taskRoot, abs).split(sep)
  const inTaskRoot =
    isInside(ctx.taskRoot, abs) && taskParts.length >= 3 && taskParts[1] === 'tasks'
  if (!isInside(ctx.memberPath, abs) && !inTaskRoot) {
    throw invalidArgument('path_outside_member', `Path ${raw} is outside this member's worktrees.`)
  }
  return abs
}

function targetPath(ctx: OpContext, raw: string | undefined): string {
  return raw === undefined ? ctx.memberPath : guardedPath(ctx, raw)
}

type Handler = (ctx: OpContext, args: Record<string, unknown>) => Promise<unknown>

const HANDLERS: Record<ScopedWorkerOp, Handler> = {
  fork: async (ctx, raw) => {
    const args = parseArgs(forkArgs, raw)
    const worktreePath = join(ctx.taskRoot, args.workstreamId, 'tasks', args.name)
    await ctx.fns.addTaskWorktree(ctx.memberPath, worktreePath, args.branch, args.base)
    return { worktreePath }
  },
  'changed-paths': async (ctx, raw) => {
    const args = parseArgs(changedPathsArgs, raw)
    if (args.to !== undefined) {
      return ctx.fns.changedBetween(ctx.memberPath, args.base, args.to, args.paths ?? NO_PATHSPECS)
    }
    if (args.worktreePath === undefined) {
      throw invalidArgument('invalid_scoped_worker_args', 'changed-paths needs a worktreePath.')
    }
    return ctx.fns.changedPaths(guardedPath(ctx, args.worktreePath), args.base)
  },
  'audited-tree': async (ctx, raw) => {
    const worktree = guardedPath(ctx, parseArgs(worktreeArgs, raw).worktreePath)
    const scratchIndex = join(dirname(worktree), `${basename(worktree)}.${ctx.newId()}.index`)
    try {
      return { treeHash: await ctx.fns.auditedTreeHash(worktree, scratchIndex) }
    } finally {
      await rm(scratchIndex, { force: true })
    }
  },
  'run-acceptance': async (ctx, raw) => {
    const args = parseArgs(acceptanceArgs, raw)
    return ctx.fns.runShellCommand(
      args.command,
      targetPath(ctx, args.worktreePath),
      args.timeoutSeconds
    )
  },
  commit: async (ctx, raw) => {
    const args = parseArgs(commitArgs, raw)
    return ctx.fns.commitAudited(
      guardedPath(ctx, args.worktreePath),
      args.message,
      args.expectedTree
    )
  },
  merge: async (ctx, raw) => ctx.fns.mergeNoFf(ctx.memberPath, parseArgs(mergeArgs, raw).branch),
  'run-gate': async (ctx, raw) => {
    const { cache, remote, branch, ...args } = parseArgs(gateArgs, raw)
    return ctx.fns.runGateCommands({
      ...args,
      repoPath: ctx.memberPath,
      ...(cache ? { cache } : {}),
      ...(remote ? { remote } : {}),
      ...(branch ? { branch } : {})
    })
  },
  cleanup: async (ctx, raw) => {
    const args = parseArgs(cleanupArgs, raw)
    await ctx.fns.removeTaskWorktree(
      ctx.memberPath,
      guardedPath(ctx, args.worktreePath),
      args.branch
    )
    return { removed: true }
  },
  head: async (ctx, raw) => {
    const args = parseArgs(headArgs, raw)
    const target = targetPath(ctx, args.worktreePath)
    return {
      head: await ctx.fns.headOf(target),
      ...(args.includeClean ? { clean: await ctx.fns.isClean(target) } : {})
    }
  }
}

/**
 * Runs one scoped-worker step for a workstream host against this peer's own copy of the member.
 * Each op calls the function the host would have run locally; the result is JSON-serialisable.
 * Throws `invalid_argument` for a path or ref the caller may not name, and a workstream error when
 * the workspace is unknown here or is not a git worktree.
 */
export async function executeScopedWorkerOp(
  deps: ScopedWorkerPeerDeps,
  params: ScopedWorkerOpParams
): Promise<unknown> {
  const workspace = await deps.resolveLocalWorkspace(params.workspaceKey)
  if (workspace?.kind !== 'git') {
    throw workstreamError(
      'worker_not_member',
      workspace
        ? `${params.workspaceKey} is not a git worktree on this host.`
        : `${params.workspaceKey} is not a workspace on this host.`
    )
  }
  const ctx: OpContext = {
    memberPath: resolve(workspace.path),
    taskRoot: join(deps.userDataDir, 'workstream-pipelines'),
    fns: { ...DEFAULT_FUNCTIONS, ...deps.functions },
    newId: deps.newId ?? (() => createUlid())
  }
  return HANDLERS[params.op](ctx, params.args)
}
