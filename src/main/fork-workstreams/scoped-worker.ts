import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  GateCacheEntry,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { PipelineStage } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { WorkstreamPipelinesDeps } from './pipeline-context'
import { lookupCache, recordCacheEntry } from './pipeline-gate-cache'
import { formatOutputTail, runShellCommand, type ShellCommandOutcome } from './pipeline-gate-git'
import { diffSnapshots, snapshotFolder } from './folder-snapshot'
import {
  addTaskWorktree,
  auditedTreeHash,
  changedPaths,
  commitAudited,
  headOf,
  isClean,
  mergeNoFf,
  removeTaskWorktree
} from './scoped-worker-git'
import {
  forkPeerWorktree,
  launchPathOf,
  parsePeerPath,
  routeScopedWorkerGit,
  routeShellCommand
} from './scoped-worker-peer-client'

const ACCEPTANCE_TIMEOUT_SECONDS = 600

export type ScopedWorkerGit = {
  addTaskWorktree: typeof addTaskWorktree
  auditedTreeHash: typeof auditedTreeHash
  changedPaths: typeof changedPaths
  commitAudited: typeof commitAudited
  headOf: typeof headOf
  isClean: typeof isClean
  mergeNoFf: typeof mergeNoFf
  removeTaskWorktree: typeof removeTaskWorktree
}

export type ScopedWorkerDeps = {
  launchWorker: WorkstreamPipelinesDeps['launchWorker']
  userDataDir: string
  now: () => Date
  newId: () => string
  acceptanceTimeoutSeconds?: number
  git?: Partial<ScopedWorkerGit>
  snapshotFolder?: typeof snapshotFolder
  diffSnapshots?: typeof diffSnapshots
  runShellCommand?: typeof runShellCommand
}

export type MemberKind = 'git' | 'folder'

export type DispatchInput = {
  workstream: Workstream
  stage: PipelineStage
  member: Member
  memberPath: string
  memberKind: MemberKind
  taskId: string
  kind: 'task' | 'fix'
  base: string
  scopeFiles: string[]
  contract: string
  acceptance: string[]
  cast: { agent: TuiAgent; model: string | null; effort: string | null }
  attempt: number
  heldLockPaths: ReadonlySet<string>
  record?: TaskRunRecord
}

export type EvaluateSpec = {
  scopeFiles: string[]
  acceptance: string[]
  memberKind: MemberKind
  cache?: Record<string, GateCacheEntry>
}

export type EvaluateResult =
  | {
      outcome: 'accepted'
      treeHash: string | null
      commit: string | null
      record: TaskRunRecord
      cacheUpdates: Record<string, GateCacheEntry>
    }
  | { outcome: 'head-moved' }
  | { outcome: 'scope-violation'; outside: string[] }
  | {
      outcome: 'acceptance-failed'
      command: string
      outputTail: string
      cacheUpdates: Record<string, GateCacheEntry>
    }
  | { outcome: 'tree-mismatch' }

export type MergeTarget = {
  repoPath: string
  integrationHead: string
  isMemberBusy: () => Promise<boolean> | boolean
}

export type MergeResult =
  | { mergeCommit: string; record: TaskRunRecord; cleanupError?: string }
  | {
      error: 'main-tree-dirty' | 'main-tree-moved' | 'member-busy' | 'conflict' | 'branch-moved'
    }

export type ScopedWorker = {
  dispatch(input: DispatchInput): Promise<TaskRunRecord>
  evaluateReturn(record: TaskRunRecord, spec: EvaluateSpec): Promise<EvaluateResult>
  merge(record: TaskRunRecord, target: MergeTarget): Promise<MergeResult>
  discard(record: TaskRunRecord, repoPath: string): Promise<void>
}

export class ScopeLockedError extends Error {
  readonly code = 'scope_locked'
  readonly paths: string[]

  constructor(paths: string[]) {
    super(`Scope files are locked by another task: ${paths.join(', ')}`)
    this.name = 'ScopeLockedError'
    this.paths = paths
  }
}

const EMPTY_RECORD: TaskRunRecord = {
  status: 'pending',
  attempt: 0,
  base: null,
  headAtDispatch: null,
  worktreePath: null,
  branch: null,
  sessionId: null,
  treeHash: null,
  commit: null,
  mergeCommit: null,
  heldBy: [],
  stopReason: null,
  reworkRulings: [],
  waitingForSlotSince: null,
  degraded: null
}

function buildBrief(input: DispatchInput): string {
  const acceptance =
    input.acceptance.length > 0
      ? input.acceptance.map((command) => `- ${command}`).join('\n')
      : '- (none)'
  return [
    `Task ${input.taskId} (${input.kind})`,
    '',
    'Contract:',
    input.contract,
    '',
    'Acceptance commands (all must pass; run them yourself before finishing):',
    acceptance,
    '',
    'Scope (hard boundary): modify only these files. Anything else, stop and report BLOCKED.',
    ...input.scopeFiles.map((path) => `- ${path}`),
    '',
    'Do not commit. Leave your changes uncommitted in the working tree; the pipeline commits them after auditing.',
    '',
    'End with exactly one status: DONE | NEEDS_CONTEXT | BLOCKED | FAILED, followed by a short report.'
  ].join('\n')
}

function failureTail(outcome: ShellCommandOutcome, timeoutSeconds: number): string {
  const tail = formatOutputTail(outcome.output) ?? ''
  if (!outcome.timedOut) {
    return tail
  }
  const note = `Command timed out after ${timeoutSeconds}s.`
  return tail ? `${note}\n${tail}` : note
}

function ranCleanly(outcome: ShellCommandOutcome): boolean {
  return outcome.exitCode === 0 && !outcome.timedOut && !outcome.spawnError
}

function parseSnapshot(text: string): Map<string, string> {
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed)) {
    throw new Error('Folder snapshot file is malformed.')
  }
  const snapshot = new Map<string, string>()
  for (const entry of parsed) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') {
      throw new Error('Folder snapshot file is malformed.')
    }
    snapshot.set(entry[0], entry[1])
  }
  return snapshot
}

function requireField<T>(value: T | null, name: string): T {
  if (value === null) {
    throw new Error(`Task record is missing ${name}.`)
  }
  return value
}

/**
 * Builds the worker that isolates each task in its own worktree (or in place for folder members),
 * audits what it changed, and commits exactly the audited tree. It never persists anything: callers
 * store the returned records and cache updates.
 */
export function createScopedWorker(deps: ScopedWorkerDeps): ScopedWorker {
  const git: ScopedWorkerGit = routeScopedWorkerGit({
    addTaskWorktree,
    auditedTreeHash,
    changedPaths,
    commitAudited,
    headOf,
    isClean,
    mergeNoFf,
    removeTaskWorktree,
    ...deps.git
  })
  const takeSnapshot = deps.snapshotFolder ?? snapshotFolder
  const diffFolder = deps.diffSnapshots ?? diffSnapshots
  const runShell = routeShellCommand(deps.runShellCommand ?? runShellCommand)
  const timeoutSeconds = deps.acceptanceTimeoutSeconds ?? ACCEPTANCE_TIMEOUT_SECONDS

  const snapshotPath = (sessionId: string): string =>
    join(deps.userDataDir, 'workstream-pipelines', 'folder-snapshots', `${sessionId}.json`)

  async function runAcceptance(
    commands: string[],
    cwd: string,
    treeHash: string | null,
    cache: Record<string, GateCacheEntry> | undefined
  ): Promise<
    | { failed: null; cacheUpdates: Record<string, GateCacheEntry> }
    | {
        failed: { command: string; outputTail: string }
        cacheUpdates: Record<string, GateCacheEntry>
      }
  > {
    let cacheUpdates: Record<string, GateCacheEntry> = {}
    for (const command of commands) {
      if (
        treeHash &&
        lookupCache({ gateCache: { ...cache, ...cacheUpdates } }, treeHash, command)
      ) {
        continue
      }
      const outcome = await runShell(command, cwd, timeoutSeconds)
      const outputTail = failureTail(outcome, timeoutSeconds)
      if (!ranCleanly(outcome)) {
        return { failed: { command, outputTail }, cacheUpdates }
      }
      if (treeHash) {
        cacheUpdates = recordCacheEntry(cacheUpdates, treeHash, command, {
          status: 'passed',
          exitCode: 0,
          ranAt: deps.now().toISOString(),
          via: 'local',
          ciRunUrl: null,
          outputTail: outputTail || null
        })
      }
    }
    return { failed: null, cacheUpdates }
  }

  async function dispatch(input: DispatchInput): Promise<TaskRunRecord> {
    const locked = input.scopeFiles.filter((path) => input.heldLockPaths.has(path))
    if (locked.length > 0) {
      throw new ScopeLockedError(locked)
    }
    const { workstream, taskId, attempt } = input
    const isFolder = input.memberKind === 'folder'
    let worktreePath = input.memberPath
    let branch: string | null = null
    let headAtDispatch: string | null = null
    let baseline: Map<string, string> | null = null
    let createdWorktree = false

    if (isFolder) {
      baseline = await takeSnapshot(input.memberPath)
    } else {
      const prior = input.record
      if (attempt > 1 && prior?.worktreePath && prior.branch) {
        worktreePath = prior.worktreePath
        branch = prior.branch
      } else {
        const name = `${taskId}-a${attempt}`
        branch = `quirky/${workstream.id.slice(0, 8)}/${name}`
        const peer = parsePeerPath(input.memberPath)
        if (peer) {
          const fork = { workstreamId: workstream.id, name, branch, base: input.base }
          worktreePath = await forkPeerWorktree(peer, fork)
        } else {
          worktreePath = join(
            deps.userDataDir,
            'workstream-pipelines',
            workstream.id,
            'tasks',
            name
          )
          await git.addTaskWorktree(input.memberPath, worktreePath, branch, input.base)
        }
        createdWorktree = true
      }
      headAtDispatch = await git.headOf(worktreePath)
    }

    const { sessionId } = await deps
      .launchWorker({
        workstream,
        stage: input.stage,
        role: input.kind === 'fix' ? 'fix' : 'work',
        member: input.member,
        memberPath: launchPathOf(worktreePath),
        surface: parsePeerPath(worktreePath) ? 'terminal' : 'chat',
        agent: input.cast.agent,
        model: input.cast.model,
        effort: input.cast.effort,
        brief: buildBrief(input),
        readOnly: false,
        interactive: false,
        additionalDirectories: []
      })
      .catch(async (error: unknown) => {
        // a retry reuses the previous attempt's worktree, which holds work worth keeping
        if (createdWorktree) {
          await git
            .removeTaskWorktree(input.memberPath, worktreePath, branch)
            .catch(() => undefined)
        }
        throw error
      })

    if (baseline) {
      const path = snapshotPath(sessionId)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, JSON.stringify([...baseline.entries()]), 'utf8')
    }

    return {
      ...(input.record ?? EMPTY_RECORD),
      status: 'running',
      attempt,
      base: input.base,
      headAtDispatch,
      worktreePath,
      branch,
      sessionId,
      treeHash: null,
      commit: null,
      mergeCommit: null,
      stopReason: null,
      waitingForSlotSince: null,
      degraded: isFolder ? 'folder' : null
    }
  }

  async function evaluateFolder(
    record: TaskRunRecord,
    spec: EvaluateSpec
  ): Promise<EvaluateResult> {
    const folder = requireField(record.worktreePath, 'worktreePath')
    const path = snapshotPath(requireField(record.sessionId, 'sessionId'))
    const baseline = parseSnapshot(await readFile(path, 'utf8'))
    const allowed = new Set(spec.scopeFiles)
    const audited = await takeSnapshot(folder)
    const outside = diffFolder(baseline, audited).filter((changed) => !allowed.has(changed))
    if (outside.length > 0) {
      return { outcome: 'scope-violation', outside }
    }
    const acceptance = await runAcceptance(spec.acceptance, folder, null, undefined)
    if (acceptance.failed) {
      return { outcome: 'acceptance-failed', ...acceptance.failed, cacheUpdates: {} }
    }
    if (diffFolder(audited, await takeSnapshot(folder)).length > 0) {
      return { outcome: 'tree-mismatch' }
    }
    await rm(path, { force: true })
    return {
      outcome: 'accepted',
      treeHash: null,
      commit: null,
      record: { ...record, status: 'accepted', treeHash: null, commit: null },
      cacheUpdates: {}
    }
  }

  async function evaluateReturn(
    record: TaskRunRecord,
    spec: EvaluateSpec
  ): Promise<EvaluateResult> {
    if (spec.memberKind === 'folder') {
      return evaluateFolder(record, spec)
    }
    const worktree = requireField(record.worktreePath, 'worktreePath')
    const base = requireField(record.base, 'base')
    if ((await git.headOf(worktree)) !== record.headAtDispatch) {
      return { outcome: 'head-moved' }
    }
    const changed = await git.changedPaths(worktree, base)
    const allowed = new Set(spec.scopeFiles)
    const outside = changed.filter((path) => !allowed.has(path)).sort()
    if (outside.length > 0) {
      return { outcome: 'scope-violation', outside }
    }

    const scratchIndex = join(dirname(worktree), `${basename(worktree)}.${deps.newId()}.index`)
    let treeHash: string
    try {
      treeHash = await git.auditedTreeHash(worktree, scratchIndex)
    } finally {
      await rm(scratchIndex, { force: true })
    }

    const acceptance = await runAcceptance(spec.acceptance, worktree, treeHash, spec.cache)
    if (acceptance.failed) {
      return {
        outcome: 'acceptance-failed',
        ...acceptance.failed,
        cacheUpdates: acceptance.cacheUpdates
      }
    }

    // acceptance must leave the audited paths untouched; commitAudited re-checks their contents
    const afterAcceptance = await git.changedPaths(worktree, base)
    if (afterAcceptance.join('\0') !== changed.join('\0')) {
      return { outcome: 'tree-mismatch' }
    }

    // nothing changed, so there is no tree to commit; head is already the audited tree
    let commit: string
    if (changed.length === 0) {
      commit = await git.headOf(worktree)
    } else {
      const committed = await git.commitAudited(
        worktree,
        `Pipeline task ${record.branch}`,
        treeHash
      )
      if ('error' in committed) {
        return { outcome: 'tree-mismatch' }
      }
      commit = committed.commit
    }
    return {
      outcome: 'accepted',
      treeHash,
      commit,
      record: { ...record, status: 'accepted', treeHash, commit },
      cacheUpdates: acceptance.cacheUpdates
    }
  }

  async function merge(record: TaskRunRecord, target: MergeTarget): Promise<MergeResult> {
    if (record.degraded === 'folder') {
      throw new Error('Folder tasks run in place and have no branch to merge.')
    }
    const branch = requireField(record.branch, 'branch')
    const worktreePath = requireField(record.worktreePath, 'worktreePath')
    if (await target.isMemberBusy()) {
      return { error: 'member-busy' }
    }
    // the worktree has the branch checked out, so its HEAD is the branch tip
    if ((await git.headOf(worktreePath)) !== record.commit) {
      return { error: 'branch-moved' }
    }
    if ((await git.headOf(target.repoPath)) !== target.integrationHead) {
      return { error: 'main-tree-moved' }
    }
    if (!(await git.isClean(target.repoPath))) {
      return { error: 'main-tree-dirty' }
    }
    const merged = await git.mergeNoFf(target.repoPath, branch)
    if ('error' in merged) {
      return { error: 'conflict' }
    }
    let cleanupError: string | undefined
    try {
      await git.removeTaskWorktree(target.repoPath, worktreePath, branch)
    } catch (error) {
      cleanupError = error instanceof Error ? error.message : String(error)
    }
    return {
      mergeCommit: merged.mergeCommit,
      record: { ...record, status: 'merged', mergeCommit: merged.mergeCommit },
      ...(cleanupError === undefined ? {} : { cleanupError })
    }
  }

  async function discard(record: TaskRunRecord, repoPath: string): Promise<void> {
    if (record.degraded === 'folder') {
      if (record.sessionId) {
        await rm(snapshotPath(record.sessionId), { force: true })
      }
      return
    }
    if (record.worktreePath) {
      await git.removeTaskWorktree(repoPath, record.worktreePath, record.branch)
    }
  }

  return { dispatch, evaluateReturn, merge, discard }
}
