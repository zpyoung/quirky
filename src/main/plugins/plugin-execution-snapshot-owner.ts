import { createHash, randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type {
  ExecutionSnapshotRunRequest,
  ExecutionSnapshotRunResult,
  ExecutionSnapshotStateQuery,
  ExecutionSnapshotStateResult
} from '../../shared/plugins/execution-snapshots'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { parsePorcelainV1Records } from '../git/porcelain-v1-records'
import { gitExecFileAsync, gitOptionalLocksDisabledEnv } from '../git/runner'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { ExecutionSnapshotsPort } from './plugin-execution-snapshots'
import { buildSanitizedEnv, runBoundedCommand } from './snapshot-check-command'
import { ensureContainedPath, resolveSnapshotCwd } from './snapshot-contained-path'
import { linkSnapshotDependencies } from './snapshot-dependency-links'
import { listUntrackedPaths, untrackedContentDigest } from './untracked-content-digest'

const GIT_TIMEOUT_MS = 30_000
// Plumbing ignores the user's external diff, textconv, colour and prefix settings.
const STAGED_PATCH = [
  'diff-index',
  '--cached',
  '-p',
  '--binary',
  '--ita-invisible-in-index',
  'HEAD'
]
const UNSTAGED_PATCH = ['diff-files', '-p', '--binary', '--ita-invisible-in-index']
const STATUS = ['status', '--porcelain=v1', '-z', '--untracked-files=normal']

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

const SNAPSHOT_ROOT_DIR = join(tmpdir(), 'quirky-plugin-snapshots')

// Named per snapshot, so a retried operation can't overwrite an intent kept after a failed removal.
function intentPath(profileDirectory: string, snapshotPath: string): string {
  const digest = createHash('sha256').update(snapshotPath).digest('hex')
  return join(profileDirectory, 'plugin-execution-snapshots', `${digest}.json`)
}

/** Reads the live checkout without taking its index lock, which would fail the user's own `git add`. */
function readSource(args: string[], cwd: string, encoding?: BufferEncoding) {
  return gitExecFileAsync(args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    env: gitOptionalLocksDisabledEnv(),
    ...(encoding ? { encoding } : {})
  })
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
      readSource(['rev-parse', '--verify', 'HEAD'], cwd).catch(() => null),
      readSource(['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd).catch(() => null),
      readSource(STATUS, cwd)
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
    const [head, status, diff, cached, untracked] = await Promise.all([
      readSource(['rev-parse', '--verify', 'HEAD'], cwd).catch(() => ({ stdout: '' })),
      readSource(STATUS, cwd),
      // latin1 maps every byte to one character, so non-UTF-8 edits can't hash alike.
      readSource(UNSTAGED_PATCH, cwd, 'latin1'),
      readSource(STAGED_PATCH, cwd, 'latin1'),
      untrackedContentDigest(cwd, GIT_TIMEOUT_MS)
    ])
    if (untracked === null) {
      return null
    }
    return createHash('sha256')
      .update(head.stdout)
      .update('\0')
      .update(status.stdout)
      .update('\0')
      .update(diff.stdout, 'latin1')
      .update('\0')
      .update(cached.stdout, 'latin1')
      .update('\0')
      .update(untracked)
      .digest('hex')
  } catch {
    return null
  }
}

async function applyWorkingTreeToSnapshot(sourcePath: string, snapshotPath: string): Promise<void> {
  // Mirror staged + unstaged tracked changes and untracked non-ignored files into the isolated snapshot.
  const untracked = await listUntrackedPaths(sourcePath, GIT_TIMEOUT_MS)
  for (const args of [STAGED_PATCH, UNSTAGED_PATCH]) {
    const patchFile = join(snapshotPath, `.quirky-snapshot-${randomUUID()}.patch`)
    try {
      // Git writes the patch itself, so its bytes are never decoded.
      await readSource([...args, `--output=${patchFile}`], sourcePath)
      if ((await stat(patchFile)).size === 0) {
        continue
      }
      await gitExecFileAsync(['apply', '--whitespace=nowarn', patchFile], {
        cwd: snapshotPath,
        timeout: GIT_TIMEOUT_MS
      })
    } finally {
      await unlink(patchFile).catch(() => {})
    }
  }
  for (const path of untracked) {
    const sourceFile = await ensureContainedPath(sourcePath, path)
    const destFile = await ensureContainedPath(snapshotPath, path)
    await mkdir(dirname(destFile), { recursive: true })
    // Copying a link's target could bring outside content in; Git checks tracked links out as links.
    const stats = await lstat(sourceFile)
    await (stats.isSymbolicLink()
      ? symlink(await readlink(sourceFile), destFile)
      : copyFile(sourceFile, destFile))
  }
}

/** False when the folder is still there, so its intent must be kept for a later start. */
async function removeOwnedSnapshot(sourcePath: string, snapshotPath: string): Promise<boolean> {
  const unregister = () =>
    gitExecFileAsync(['worktree', 'remove', '--force', snapshotPath], {
      cwd: sourcePath,
      timeout: GIT_TIMEOUT_MS
    }).catch(() => {})
  await unregister()
  await rm(snapshotPath, { recursive: true, force: true }).catch(() => {})
  // Git needs the parent folder to match a missing path under macOS's symlinked temp directory.
  await mkdir(dirname(snapshotPath), { recursive: true, mode: 0o700 }).catch(() => {})
  // Retry instead of `worktree prune`, which would also drop user worktrees on unplugged drives.
  await unregister()
  return lstat(snapshotPath).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  )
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
        if (!(await removeOwnedSnapshot(parsed.sourcePath, parsed.snapshotPath))) {
          continue
        }
      }
    } catch {
      // Malformed intent files are removed without touching any user path.
    }
    await unlink(file).catch(() => {})
  }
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
      const intentFile = intentPath(deps.profileDirectory, snapshotPath)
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
        await linkSnapshotDependencies(resolved.path, snapshotPath, GIT_TIMEOUT_MS)
        for (const overlay of request.overlays ?? []) {
          const target = await ensureContainedPath(snapshotPath, overlay.relativePath)
          await mkdir(dirname(target), { recursive: true })
          // Writing through a link would land outside the snapshot.
          if ((await lstat(target).catch(() => null))?.isSymbolicLink()) {
            await unlink(target)
          }
          await writeFile(target, overlay.content, 'utf8')
        }
        const cwd = await resolveSnapshotCwd(snapshotPath, request.cwdRelative)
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
        if (await removeOwnedSnapshot(resolved.path, snapshotPath)) {
          await unlink(intentFile).catch(() => {})
        }
      }
    }
  }
}

export function executionSnapshotsOwner(
  store: Pick<Store, 'getFolderWorkspace'>,
  runtime: Pick<QuirkyRuntimeService, 'showTerminalWorkspaceLaunchScope'>,
  profileDirectory: string,
  countActiveSessions: (workspaceId: string) => number = () => 0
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
    countActiveSessions
  })
}
