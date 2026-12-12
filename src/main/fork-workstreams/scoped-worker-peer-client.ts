import { z } from 'zod'
import { parseExecutionHostId } from '../../shared/execution-host'
import {
  gateCacheEntrySchema,
  gateRecordSchema
} from '../../shared/fork-workstreams/pipeline-stage-kinds-schema'
import type { Member } from '../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import type { ShellCommandOutcome } from './pipeline-gate-git'
import type { ScopedWorkerGit } from './scoped-worker'
import type { ScopedWorkerOp } from './scoped-worker-peer'
import type { TaskGraphEngine } from './task-graph-engine'
import { workstreamError } from './workstream-escalation-port'

const CAPABILITY_CACHE_MS = 15_000
const OP_TIMEOUT_MS = 120_000
const GATE_SLACK_MS = 60_000
const PEER_SCHEME = 'quirky-peer://'

/** How the workstream host reaches the peer that owns a remote member. */
export type PeerTaskPort = {
  /** False for a host that is not a paired runtime, is unreachable, or predates peer tasks. */
  supportsPeerTasks: (hostId: string) => Promise<boolean>
  call: (
    environmentId: string,
    workspaceKey: string,
    op: ScopedWorkerOp,
    args: Record<string, unknown>,
    timeoutMs?: number
  ) => Promise<unknown>
}

export function createPeerTaskPort(deps: {
  capability: string
  hasCapability: (environmentId: string, capability: string) => Promise<boolean>
  callPeer: (
    environmentId: string,
    method: string,
    params: unknown,
    timeoutMs: number
  ) => Promise<unknown>
  now?: () => number
}): PeerTaskPort {
  const now = deps.now ?? Date.now
  const probes = new Map<string, { supported: boolean; at: number }>()
  return {
    supportsPeerTasks: async (hostId) => {
      const host = parseExecutionHostId(hostId)
      if (host?.kind !== 'runtime') {
        return false
      }
      const cached = probes.get(host.environmentId)
      if (cached && now() - cached.at < CAPABILITY_CACHE_MS) {
        return cached.supported
      }
      const supported = await deps
        .hasCapability(host.environmentId, deps.capability)
        .catch(() => false)
      probes.set(host.environmentId, { supported, at: now() })
      return supported
    },
    call: (environmentId, workspaceKey, op, args, timeoutMs = OP_TIMEOUT_MS) =>
      deps.callPeer(environmentId, 'pipeline.scopedWorkerOp', { workspaceKey, op, args }, timeoutMs)
  }
}

// one runtime per process: the target paths the scheduler hands around carry the peer, not this port
let boundPort: PeerTaskPort | null = null

export function bindPeerTaskPort(port: PeerTaskPort | null): void {
  boundPort = port
}

export function peerTaskPort(): PeerTaskPort | null {
  return boundPort
}

type ShellRunner = (
  command: string,
  cwd: string,
  timeoutSeconds: number
) => Promise<ShellCommandOutcome>
type HeadReader = (directory: string) => Promise<string | null>
type DirtyReader = (directory: string) => Promise<boolean | null>

export type PeerPath = { environmentId: string; workspaceKey: string; worktreePath: string | null }

/**
 * A remote member's stand-in for a local path. Scheduler code passes `target.path` and a task's
 * `worktreePath` to git helpers; these tokens let the routed helpers find the owning peer.
 */
export function peerMemberPath(environmentId: string, workspaceKey: string): string {
  return `${PEER_SCHEME}${encodeURIComponent(environmentId)}/${encodeURIComponent(workspaceKey)}`
}

export function peerWorktreePath(member: PeerPath, worktreePath: string): string {
  const base = peerMemberPath(member.environmentId, member.workspaceKey)
  return `${base}?worktree=${encodeURIComponent(worktreePath)}`
}

export function parsePeerPath(path: string): PeerPath | null {
  if (!path.startsWith(PEER_SCHEME)) {
    return null
  }
  const [main = '', query] = path.slice(PEER_SCHEME.length).split('?')
  const [environmentId, workspaceKey, ...rest] = main.split('/')
  if (!environmentId || !workspaceKey || rest.length > 0) {
    return null
  }
  const worktree = query?.startsWith('worktree=') ? query.slice('worktree='.length) : null
  return {
    environmentId: decodeURIComponent(environmentId),
    workspaceKey: decodeURIComponent(workspaceKey),
    worktreePath: worktree === null ? null : decodeURIComponent(worktree)
  }
}

/** The directory an agent session should start in: the peer's own path for a peer worktree. */
export function launchPathOf(path: string): string {
  return parsePeerPath(path)?.worktreePath ?? path
}

/** The member's peer path when it is a git worktree on a paired runtime; capability is checked separately. */
export function peerGitMemberPath(member: Member): string | null {
  const host = parseExecutionHostId(member.hostId)
  if (host?.kind !== 'runtime' || parseWorkspaceKey(member.workspaceKey)?.type !== 'worktree') {
    return null
  }
  return peerMemberPath(host.environmentId, member.workspaceKey)
}

function requirePort(): PeerTaskPort {
  if (!boundPort) {
    throw new Error('No peer connection is available for this remote member.')
  }
  return boundPort
}

async function callOp<T>(
  path: PeerPath,
  op: ScopedWorkerOp,
  args: Record<string, unknown>,
  schema: z.ZodType<T>,
  timeoutMs?: number
): Promise<T> {
  const raw = await requirePort().call(path.environmentId, path.workspaceKey, op, args, timeoutMs)
  return schema.parse(raw)
}

function worktreeArg(path: PeerPath): Record<string, unknown> {
  return path.worktreePath === null ? {} : { worktreePath: path.worktreePath }
}

const stringList = z.array(z.string())
const headResult = z.object({ head: z.string(), clean: z.boolean().optional() })
const treeResult = z.object({ treeHash: z.string() })
const commitResult = z.union([
  z.object({ commit: z.string() }),
  z.object({ error: z.enum(['tree-mismatch', 'dirty-after-commit']) })
])
const mergeResult = z.union([
  z.object({ mergeCommit: z.string() }),
  z.object({ error: z.literal('conflict') })
])
const shellResult = z.object({
  exitCode: z.number().nullable(),
  timedOut: z.boolean(),
  spawnError: z.boolean(),
  output: z.string()
})
const gateResult = z.object({
  record: gateRecordSchema,
  cacheUpdates: z.record(z.string(), gateCacheEntrySchema)
})

/** Creates the task worktree on the peer; returns a token for it that routes later git calls back. */
export async function forkPeerWorktree(
  member: PeerPath,
  args: { workstreamId: string; name: string; branch: string; base: string }
): Promise<string> {
  const { worktreePath } = await callOp(
    member,
    'fork',
    args,
    z.object({ worktreePath: z.string() })
  )
  return peerWorktreePath(member, worktreePath)
}

/** Sends a git call to the owning peer when its path is a peer token, else runs it locally. */
export function routeScopedWorkerGit(local: ScopedWorkerGit): ScopedWorkerGit {
  return {
    ...local,
    auditedTreeHash: async (worktree, scratchIndex) => {
      const peer = parsePeerPath(worktree)
      return peer
        ? (await callOp(peer, 'audited-tree', worktreeArg(peer), treeResult)).treeHash
        : local.auditedTreeHash(worktree, scratchIndex)
    },
    changedPaths: (worktree, base) => {
      const peer = parsePeerPath(worktree)
      return peer
        ? callOp(peer, 'changed-paths', { ...worktreeArg(peer), base }, stringList)
        : local.changedPaths(worktree, base)
    },
    commitAudited: (worktree, message, expectedTree) => {
      const peer = parsePeerPath(worktree)
      return peer
        ? callOp(peer, 'commit', { ...worktreeArg(peer), message, expectedTree }, commitResult)
        : local.commitAudited(worktree, message, expectedTree)
    },
    headOf: async (path) => {
      const peer = parsePeerPath(path)
      return peer
        ? (await callOp(peer, 'head', worktreeArg(peer), headResult)).head
        : local.headOf(path)
    },
    isClean: async (path) => {
      const peer = parsePeerPath(path)
      if (!peer) {
        return local.isClean(path)
      }
      const args = { ...worktreeArg(peer), includeClean: true }
      return (await callOp(peer, 'head', args, headResult)).clean === true
    },
    mergeNoFf: (repoPath, branch) => {
      const peer = parsePeerPath(repoPath)
      return peer
        ? callOp(peer, 'merge', { branch }, mergeResult)
        : local.mergeNoFf(repoPath, branch)
    },
    removeTaskWorktree: async (repoPath, worktreePath, branch) => {
      const peer = parsePeerPath(worktreePath)
      if (!peer) {
        return local.removeTaskWorktree(repoPath, worktreePath, branch)
      }
      if (peer.worktreePath !== null) {
        await callOp(peer, 'cleanup', { worktreePath: peer.worktreePath, branch }, z.unknown())
      }
    }
  }
}

/** Runs an acceptance command on the peer when `cwd` is a peer worktree token. */
export function routeShellCommand(local: ShellRunner): ShellRunner {
  return (command, cwd, timeoutSeconds) => {
    const peer = parsePeerPath(cwd)
    return peer
      ? callOp(
          peer,
          'run-acceptance',
          { ...worktreeArg(peer), command, timeoutSeconds },
          shellResult,
          timeoutSeconds * 1000 + GATE_SLACK_MS
        )
      : local(command, cwd, timeoutSeconds)
  }
}

type RoutedEngine = Pick<
  TaskGraphEngine,
  'runGate' | 'changedBetween' | 'commitsBetween' | 'listTestFiles' | 'grepFiles'
>

/**
 * Sends gate runs and diff reads for a peer member to its peer. A failed diff read throws, as a
 * local git failure does, so a guard never mistakes an unreadable diff for an empty one.
 */
export function routeTaskGraphEngine(local: RoutedEngine): RoutedEngine {
  return {
    runGate: (input, deps) => {
      const peer = parsePeerPath(input.repoPath)
      if (!peer) {
        return local.runGate(input, deps)
      }
      const { repoPath: _repoPath, now: _now, ...args } = input
      const timeoutMs = (input.commands.length + 1) * input.timeoutSeconds * 1000 + GATE_SLACK_MS
      return callOp(peer, 'run-gate', args, gateResult, timeoutMs)
    },
    changedBetween: async (repoPath, from, to, paths) => {
      const peer = parsePeerPath(repoPath)
      if (!peer) {
        return local.changedBetween(repoPath, from, to, paths)
      }
      if (paths.length === 0) {
        return []
      }
      // empty would read as "nothing changed" to the widen/rework guards, so a failed read refuses
      return callOp(peer, 'changed-paths', { base: from, to, paths }, stringList).catch(
        (error: unknown) => {
          throw workstreamError(
            'scoped_worker_unavailable',
            `Could not read changed paths from the remote host: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      )
    },
    // no peer op reads these, so targeted selection falls back to the stage's configured commands
    commitsBetween: (repoPath, from, to) =>
      parsePeerPath(repoPath) ? Promise.resolve([]) : local.commitsBetween(repoPath, from, to),
    listTestFiles: (repoPath) =>
      parsePeerPath(repoPath) ? Promise.resolve([]) : local.listTestFiles(repoPath),
    grepFiles: (repoPath, token) =>
      parsePeerPath(repoPath) ? Promise.resolve([]) : local.grepFiles(repoPath, token)
  }
}

export function hostSupportsPeerTasks(hostId: string): Promise<boolean> {
  return boundPort ? boundPort.supportsPeerTasks(hostId) : Promise.resolve(false)
}

/** `readGitHead` that asks the peer when the directory is a peer token; a peer failure reads as unknown. */
export function routeGitHeadReader(local: HeadReader): HeadReader {
  return async (directory) => {
    const peer = parsePeerPath(directory)
    if (!peer) {
      return local(directory)
    }
    return callOp(peer, 'head', worktreeArg(peer), headResult).then(
      (result) => result.head,
      () => null
    )
  }
}

export function routeGitDirtyReader(local: DirtyReader): DirtyReader {
  return async (directory) => {
    const peer = parsePeerPath(directory)
    if (!peer) {
      return local(directory)
    }
    const args = { ...worktreeArg(peer), includeClean: true }
    return callOp(peer, 'head', args, headResult).then(
      (result) => (result.clean === undefined ? null : !result.clean),
      () => null
    )
  }
}
