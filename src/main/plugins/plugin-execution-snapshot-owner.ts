import { spawnProcess } from '@quirky/process-host'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type {
  ExecutionSnapshotRunRequest,
  ExecutionSnapshotRunResult,
  ExecutionSnapshotStateQuery,
  ExecutionSnapshotStateResult
} from '../../shared/plugins/execution-snapshots'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'
import { parsePorcelainV1Records } from '../git/porcelain-v1-records'
import { gitExecFileAsync } from '../git/runner'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { ExecutionSnapshotsPort } from './plugin-execution-snapshots'

const MAX_OUTPUT_BYTES = 32 * 1024
const GIT_TIMEOUT_MS = 30_000

export type ResolvedSnapshotWorkspace =
  | { kind: 'git'; path: string; remote: boolean }
  | { kind: 'folder'; path: string; remote: boolean }
  | null

type SnapshotIntent = {
  pluginKey: string
  operationId: string
  sourcePath: string
  snapshotPath: string
  createdAt: number
}

function capOutput(value: string): string {
  const clean = stripAnsiEscapeSequences(value)
  if (Buffer.byteLength(clean) <= MAX_OUTPUT_BYTES) {
    return clean
  }
  return clean.slice(-MAX_OUTPUT_BYTES)
}

const SNAPSHOT_ROOT_DIR = join(tmpdir(), 'quirky-plugin-snapshots')

function intentPath(profileDirectory: string, pluginKey: string, operationId: string): string {
  const digest = createHash('sha256').update(`${pluginKey}\0${operationId}`).digest('hex')
  return join(profileDirectory, 'plugin-execution-snapshots', `${digest}.json`)
}

async function readGitState(cwd: string): Promise<
  | {
      ok: true
      headOid: string | null
      branch: string | null
      dirty: boolean
      dirtyPaths: string[]
    }
  | { ok: false }
> {
  try {
    const [headResult, branchResult, statusResult] = await Promise.all([
      gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], {
        cwd,
        timeout: GIT_TIMEOUT_MS
      }).catch(() => null),
      gitExecFileAsync(['symbolic-ref', '--quiet', '--short', 'HEAD'], {
        cwd,
        timeout: GIT_TIMEOUT_MS
      }).catch(() => null),
      gitExecFileAsync(['status', '--porcelain=v1', '-z'], {
        cwd,
        timeout: GIT_TIMEOUT_MS
      })
    ])
    const headRaw = headResult?.stdout.trim() ?? ''
    const headOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(headRaw) ? headRaw : null
    const branch = branchResult?.stdout.trim() || null
    const records = parsePorcelainV1Records(statusResult.stdout)
    const dirtyPaths = records.map((r) => r.path).slice(0, 500)
    return {
      ok: true,
      headOid,
      branch,
      dirty: records.length > 0,
      dirtyPaths
    }
  } catch {
    return { ok: false }
  }
}

async function gitFingerprint(cwd: string): Promise<string | null> {
  try {
    const [head, status, diff, cached] = await Promise.all([
      gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], { cwd, timeout: GIT_TIMEOUT_MS }).catch(
        () => ({ stdout: '' })
      ),
      gitExecFileAsync(['status', '--porcelain=v1', '-z'], { cwd, timeout: GIT_TIMEOUT_MS }),
      gitExecFileAsync(['diff', '--no-ext-diff', '--binary'], { cwd, timeout: GIT_TIMEOUT_MS }),
      gitExecFileAsync(['diff', '--cached', '--no-ext-diff', '--binary'], {
        cwd,
        timeout: GIT_TIMEOUT_MS
      })
    ])
    return createHash('sha256')
      .update(head.stdout)
      .update('\0')
      .update(status.stdout)
      .update('\0')
      .update(diff.stdout)
      .update('\0')
      .update(cached.stdout)
      .digest('hex')
  } catch {
    return null
  }
}

async function ensureContainedPath(rootDir: string, relativePath: string): Promise<string> {
  const realRoot = await realpath(rootDir)
  const candidate = resolve(realRoot, relativePath)
  const rel = relative(realRoot, candidate)
  if (!rel || rel.startsWith('..') || rel.includes(`${sep}.git${sep}`) || rel === '.git') {
    throw new Error('path_escape')
  }
  // Verify existing ancestor symlinks do not escape realRoot.
  let parent = dirname(candidate)
  while (parent !== realRoot && parent.startsWith(realRoot + sep)) {
    try {
      const realParent = await realpath(parent)
      if (realParent !== realRoot && !realParent.startsWith(realRoot + sep)) {
        throw new Error('path_escape')
      }
      break
    } catch (error) {
      if (error instanceof Error && error.message === 'path_escape') {
        throw error
      }
      parent = dirname(parent)
    }
  }
  return candidate
}

async function applyWorkingTreeToSnapshot(sourcePath: string, snapshotPath: string): Promise<void> {
  // Mirror staged + unstaged tracked changes and untracked non-ignored files into the isolated snapshot.
  const [staged, unstaged, status] = await Promise.all([
    gitExecFileAsync(['diff', '--cached', '--binary'], {
      cwd: sourcePath,
      timeout: GIT_TIMEOUT_MS
    }),
    gitExecFileAsync(['diff', '--binary'], { cwd: sourcePath, timeout: GIT_TIMEOUT_MS }),
    gitExecFileAsync(['status', '--porcelain=v1', '-z'], {
      cwd: sourcePath,
      timeout: GIT_TIMEOUT_MS
    })
  ])
  for (const patch of [staged.stdout, unstaged.stdout]) {
    if (!patch) {
      continue
    }
    const patchFile = join(snapshotPath, `.quirky-snapshot-${randomUUID()}.patch`)
    await writeFile(patchFile, patch, 'utf8')
    try {
      await gitExecFileAsync(['apply', '--whitespace=nowarn', patchFile], {
        cwd: snapshotPath,
        timeout: GIT_TIMEOUT_MS
      })
    } finally {
      await unlink(patchFile).catch(() => {})
    }
  }
  for (const record of parsePorcelainV1Records(status.stdout)) {
    if (record.xy !== '??') {
      continue
    }
    const sourceFile = await ensureContainedPath(sourcePath, record.path)
    const destFile = await ensureContainedPath(snapshotPath, record.path)
    await mkdir(dirname(destFile), { recursive: true })
    await writeFile(destFile, await readFile(sourceFile))
  }
}

async function removeOwnedSnapshot(sourcePath: string, snapshotPath: string): Promise<void> {
  await gitExecFileAsync(['worktree', 'remove', '--force', snapshotPath], {
    cwd: sourcePath,
    timeout: GIT_TIMEOUT_MS
  }).catch(() => {})
  await rm(snapshotPath, { recursive: true, force: true }).catch(() => {})
  await gitExecFileAsync(['worktree', 'prune'], {
    cwd: sourcePath,
    timeout: GIT_TIMEOUT_MS
  }).catch(() => {})
}

/** Cleans up isolated snapshot worktrees left behind by an interrupted host run. */
export async function reconcileOwnedExecutionSnapshots(profileDirectory: string): Promise<void> {
  const dir = join(profileDirectory, 'plugin-execution-snapshots')
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json')) {
      continue
    }
    const file = join(dir, entry)
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<SnapshotIntent>
      if (
        typeof parsed.sourcePath === 'string' &&
        typeof parsed.snapshotPath === 'string' &&
        parsed.snapshotPath.startsWith(SNAPSHOT_ROOT_DIR)
      ) {
        await removeOwnedSnapshot(parsed.sourcePath, parsed.snapshotPath)
      }
    } catch {
      // Malformed intent files are removed without touching any user path.
    }
    await unlink(file).catch(() => {})
  }
}

function buildSanitizedEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {}
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'TERM']) {
    if (process.env[key] !== undefined) {
      base[key] = process.env[key]
    }
  }
  if (extra) {
    Object.assign(base, extra)
  }
  return base
}

async function runBoundedCommand(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutSeconds: number,
  signal: AbortSignal
): Promise<{
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  stdout: string
  stderr: string
}> {
  const { promise, resolve: finish } = Promise.withResolvers<{
    exitCode: number | null
    timedOut: boolean
    cancelled: boolean
    stdout: string
    stderr: string
  }>()
  let stdout = ''
  let stderr = ''
  let timedOut = false
  let cancelled = false
  let settled = false
  let forceKillTimer: NodeJS.Timeout | undefined

  const child = spawnProcess({
    program: '/bin/sh',
    args: ['-c', command],
    cwd,
    detached: true,
    env
  })

  const killGroup = () => {
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill()
      }
    } else {
      child.kill()
    }
    forceKillTimer = setTimeout(() => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill()
        }
      } else {
        child.kill()
      }
    }, 1500)
    forceKillTimer.unref?.()
  }

  const done = (exitCode: number | null) => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timeoutTimer)
    clearTimeout(forceKillTimer)
    signal.removeEventListener('abort', onAbort)
    finish({ exitCode, timedOut, cancelled, stdout, stderr })
  }

  const onAbort = () => {
    cancelled = true
    killGroup()
  }

  const timeoutTimer = setTimeout(() => {
    timedOut = true
    killGroup()
  }, timeoutSeconds * 1000)
  timeoutTimer.unref?.()

  if (signal.aborted) {
    onAbort()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
  }

  child.stdout?.on('data', (chunk: Buffer | string) => {
    stdout = capOutput(stdout + String(chunk))
  })
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderr = capOutput(stderr + String(chunk))
  })
  child.on('error', () => done(null))
  child.on('exit', (code) => done(code))

  return promise
}

export function createExecutionSnapshotsHost(deps: {
  profileDirectory: string
  resolveWorkspace: (workspaceId: string) => Promise<ResolvedSnapshotWorkspace>
  countActiveSessions: (workspaceId: string) => number
}): ExecutionSnapshotsPort {
  return {
    async readState(query: ExecutionSnapshotStateQuery): Promise<ExecutionSnapshotStateResult> {
      if (query.hostId && query.hostId !== LOCAL_EXECUTION_HOST_ID) {
        return { state: 'unavailable', reason: 'peer_unsupported' }
      }
      const resolved = await deps.resolveWorkspace(query.workspaceId)
      if (!resolved) {
        return { state: 'unavailable', reason: 'not_found' }
      }
      if (resolved.remote) {
        return { state: 'unavailable', reason: 'peer_unsupported' }
      }
      const activeSessions = deps.countActiveSessions(query.workspaceId)
      if (resolved.kind === 'folder') {
        return { state: 'folder', activeSessions }
      }
      const git = await readGitState(resolved.path)
      if (!git.ok) {
        return { state: 'unavailable', reason: 'git_unreadable' }
      }
      return {
        state: 'git',
        headOid: git.headOid,
        branch: git.branch,
        dirty: git.dirty,
        dirtyPaths: git.dirtyPaths,
        activeSessions
      }
    },

    async run(
      pluginKey: string,
      request: ExecutionSnapshotRunRequest,
      signal: AbortSignal
    ): Promise<ExecutionSnapshotRunResult> {
      if (request.hostId && request.hostId !== LOCAL_EXECUTION_HOST_ID) {
        return { status: 'unavailable', reason: 'peer_unsupported' }
      }
      const resolved = await deps.resolveWorkspace(request.workspaceId)
      if (!resolved) {
        return { status: 'unavailable', reason: 'not_found' }
      }
      if (resolved.remote) {
        return { status: 'unavailable', reason: 'peer_unsupported' }
      }
      if (resolved.kind === 'folder') {
        return { status: 'unavailable', reason: 'folder_workspace' }
      }
      const beforeState = await readGitState(resolved.path)
      if (!beforeState.ok || !beforeState.headOid) {
        return { status: 'unavailable', reason: 'git_unreadable' }
      }
      const beforeFingerprint = await gitFingerprint(resolved.path)
      if (!beforeFingerprint) {
        return { status: 'unavailable', reason: 'git_unreadable' }
      }
      const targetRef = request.baseRef ?? beforeState.headOid
      const snapshotPath = join(
        SNAPSHOT_ROOT_DIR,
        pluginKey.replace(/[^a-z0-9._-]/gi, '_'),
        `${randomUUID()}`
      )
      const intentFile = intentPath(deps.profileDirectory, pluginKey, request.operationId)
      const startedAt = Date.now()
      await mkdir(dirname(intentFile), { recursive: true, mode: 0o700 })
      await mkdir(dirname(snapshotPath), { recursive: true, mode: 0o700 })
      await writeFile(
        intentFile,
        JSON.stringify({
          pluginKey,
          operationId: request.operationId,
          sourcePath: resolved.path,
          snapshotPath,
          createdAt: startedAt
        } satisfies SnapshotIntent),
        'utf8'
      )

      try {
        await gitExecFileAsync(['worktree', 'add', '--detach', snapshotPath, targetRef], {
          cwd: resolved.path,
          timeout: GIT_TIMEOUT_MS
        })
        if (!request.baseRef) {
          await applyWorkingTreeToSnapshot(resolved.path, snapshotPath)
        }
        for (const overlay of request.overlays ?? []) {
          const target = await ensureContainedPath(snapshotPath, overlay.relativePath)
          await mkdir(dirname(target), { recursive: true })
          await writeFile(target, overlay.content, 'utf8')
        }
        const cwd = request.cwdRelative
          ? await ensureContainedPath(snapshotPath, request.cwdRelative)
          : snapshotPath
        if (signal.aborted) {
          return { status: 'unavailable', reason: 'cancelled' }
        }
        const outcome = await runBoundedCommand(
          request.command,
          cwd,
          buildSanitizedEnv(request.env),
          request.timeoutSeconds,
          signal
        )
        if (outcome.cancelled) {
          return { status: 'unavailable', reason: 'cancelled' }
        }
        const afterState = await readGitState(resolved.path)
        const afterFingerprint = await gitFingerprint(resolved.path)
        return {
          status: 'completed',
          exitCode: outcome.exitCode,
          timedOut: outcome.timedOut,
          stdout: outcome.stdout,
          stderr: outcome.stderr,
          headBefore: beforeState.headOid,
          headAfter: afterState.ok ? afterState.headOid : null,
          sourceChanged: afterFingerprint === null || afterFingerprint !== beforeFingerprint,
          durationMs: Math.max(0, Date.now() - startedAt)
        }
      } catch {
        return { status: 'unavailable', reason: 'snapshot_failed' }
      } finally {
        await removeOwnedSnapshot(resolved.path, snapshotPath)
        await unlink(intentFile).catch(() => {})
      }
    }
  }
}

export function executionSnapshotsOwner(
  store: Pick<Store, 'getFolderWorkspace'>,
  runtime: Pick<QuirkyRuntimeService, 'showTerminalWorkspaceLaunchScope'>,
  profileDirectory: string
): ExecutionSnapshotsPort {
  return createExecutionSnapshotsHost({
    profileDirectory,
    async resolveWorkspace(workspaceId) {
      if (workspaceId.startsWith('folder:')) {
        const folderId = workspaceId.slice('folder:'.length)
        const folder = store.getFolderWorkspace(folderId)
        if (!folder) {
          return null
        }
        return { kind: 'folder', path: folder.folderPath, remote: !!folder.connectionId }
      }
      if (workspaceId.startsWith('worktree:')) {
        const worktreeId = workspaceId.slice('worktree:'.length)
        try {
          const scope = await runtime.showTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
          return {
            kind: 'git',
            path: scope.path,
            remote: !!scope.connectionId
          }
        } catch {
          return null
        }
      }
      return null
    },
    countActiveSessions(workspaceId) {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return 0
      }
      return host.deps.store.listRecords().filter((record) => {
        if (record.sleptAt || record.lease.deathEvidence) {
          return false
        }
        const key =
          record.location.workspaceKind === 'folder'
            ? `folder:${record.location.workspaceId}`
            : `worktree:${record.location.workspaceId}`
        return key === workspaceId
      }).length
    }
  })
}
