import { posix } from 'node:path'
import { SOURCE_SNAPSHOT_LIMITS } from '../../shared/plugins/source-snapshots'
import { filesystemErrorCode } from '../fork-heimdall/filesystem-error-code'
// Not '../git/runner': the CLI type-checks this file, and that module also brings in the gh runner.
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../git/command-runner/git-exec-file'
import { gitOptionalLocksDisabledEnv, offlineGitEnv } from '../git/command-runner/git-process-env'

const GIT_TIMEOUT_MS = 20_000
const LISTING_MAX_BUFFER = 64 * 1024 * 1024
const BATCH_BYTES = 16 * 1024 * 1024
const BATCH_OBJECTS = 1000
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// A repository's fsmonitor setting names a program that `ls-files` would otherwise start.
const READ_ONLY_CONFIG = ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false']

export type GitTreeEntry = { mode: string; type: string; oid: string; bytes: number; path: string }

// File names never go on a command line, where a process list or an error message would show them.
function readOnlyGit(cwd: string, signal: AbortSignal) {
  return {
    cwd,
    signal,
    timeout: GIT_TIMEOUT_MS,
    admissionTier: 'background' as const,
    maxBuffer: LISTING_MAX_BUFFER,
    env: { ...offlineGitEnv(gitOptionalLocksDisabledEnv()), GIT_NO_REPLACE_OBJECTS: '1' }
  }
}

async function gitText(cwd: string, args: string[], signal: AbortSignal): Promise<string> {
  return (await gitExecFileAsync([...READ_ONLY_CONFIG, ...args], readOnlyGit(cwd, signal))).stdout
}

async function commitOrNull(
  cwd: string,
  args: string[],
  absentExitCodes: readonly number[],
  signal: AbortSignal
): Promise<string | null> {
  try {
    const commit = (await gitText(cwd, args, signal)).trim()
    return COMMIT.test(commit) ? commit : null
  } catch (error) {
    const code = filesystemErrorCode(error)
    if (typeof code === 'number' && absentExitCodes.includes(code)) {
      return null
    }
    throw error
  }
}

/** HEAD's commit, or null before the first commit. Throws outside a readable repository. */
export async function sourceHeadCommit(cwd: string, signal: AbortSignal): Promise<string | null> {
  await gitText(cwd, ['rev-parse', '--git-dir'], signal)
  return commitOrNull(cwd, ['rev-parse', '--quiet', '--verify', 'HEAD^{commit}'], [1], signal)
}

/** Where `head` left `base`: always in this checkout's own history, whatever commit was asked for. */
export function sourceBaseCommit(
  cwd: string,
  base: string,
  head: string,
  signal: AbortSignal
): Promise<string | null> {
  // 1 is no shared history and 128 an unknown commit; both answer alike.
  return commitOrNull(cwd, ['merge-base', base, head], [1, 128], signal)
}

/** Tracked files plus new ones the repository does not ignore. A nested repository ends in `/`. */
export async function listGitWorkingPaths(cwd: string, signal: AbortSignal): Promise<string[]> {
  const listed = await gitText(
    cwd,
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    signal
  )
  return [...new Set(listed.split('\0').filter(Boolean))]
}

/** The branch and commit checked out now. Null before the first commit or outside a repository. */
export async function gitCheckedOut(
  cwd: string,
  signal: AbortSignal
): Promise<{ ref: string; commit: string } | null> {
  const answer = await gitText(
    cwd,
    ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'],
    signal
  ).catch(() => '')
  const [commit = '', ref = ''] = answer.trim().split('\n')
  return COMMIT.test(commit) && ref ? { ref: ref === 'HEAD' ? commit : ref, commit } : null
}

/** Paths git gained since `commit`, and new files it doesn't track or ignore. */
export async function listAddedGitPaths(
  cwd: string,
  commit: string,
  signal: AbortSignal
): Promise<string[]> {
  // Compared with the index, so no filter runs on a working file.
  const added = ['diff', '--cached', '--name-only', '-z', '--no-renames', '--no-ext-diff']
  const lists = await Promise.all(
    [
      [...added, '--relative', '--diff-filter=A', commit, '--'],
      ['ls-files', '-z', '--others', '--exclude-standard']
    ].map((args) => gitText(cwd, args, signal).catch(() => ''))
  )
  return lists.flatMap((listed) => listed.split('\0').filter(Boolean))
}

async function treeEntries(
  cwd: string,
  args: string[],
  signal: AbortSignal
): Promise<GitTreeEntry[]> {
  const listed = await gitText(cwd, ['ls-tree', '-z', '-l', ...args], signal)
  return listed
    .split('\0')
    .filter(Boolean)
    .map((row) => {
      const match = /^([0-7]{6}) ([a-z]+) ([0-9a-f]{40,64}) +(\d+|-|BAD)\t([\s\S]+)$/.exec(row)
      if (!match) {
        throw new Error('malformed_tree')
      }
      const [, mode, type, oid, bytes, path] = match
      return {
        mode: mode!,
        type: type!,
        oid: oid!,
        // `-` is a submodule and `BAD` a blob a partial clone never fetched.
        bytes: Number(bytes) || 0,
        path: path!
      }
    })
}

export function listGitTree(
  cwd: string,
  commit: string,
  signal: AbortSignal
): Promise<GitTreeEntry[]> {
  return treeEntries(cwd, ['-r', commit], signal)
}

/** What a tree holds at a path from `cwd`, with its mode, or null when it has nothing there. */
export async function findGitTreeEntry(
  cwd: string,
  tree: string,
  path: string,
  signal: AbortSignal
): Promise<Omit<GitTreeEntry, 'path'> | null> {
  const { dir, base } = posix.parse(path)
  if (dir.includes('\n')) {
    // Git reads one name a line, so this would find another folder.
    return null
  }
  const [folder] = await findGitObjects(cwd, [`${tree}:./${dir}`], signal)
  if (folder?.type !== 'tree') {
    return null
  }
  const entries = await treeEntries(cwd, ['--full-tree', folder.oid], signal)
  return entries.find((entry) => entry.path === base) ?? null
}

/** Files that differ between two trees, a renamed one by both of its names. */
export async function listChangedTreePaths(
  cwd: string,
  before: string,
  after: string,
  signal: AbortSignal
): Promise<string[]> {
  const listed = await gitText(
    cwd,
    ['diff-tree', '-r', '-z', '--name-only', '--no-renames', before, after],
    signal
  )
  return listed.split('\0').filter(Boolean)
}

/** What each name stands for, such as `HEAD:src/app.ts`, or `:src/app.ts` in the index. */
export async function findGitObjects(
  cwd: string,
  names: readonly string[],
  signal: AbortSignal
): Promise<({ type: string; oid: string; bytes: number } | null)[]> {
  const { stdout } = await gitExecFileAsyncBuffer(
    [...READ_ONLY_CONFIG, 'cat-file', '--batch-check'],
    { ...readOnlyGit(cwd, signal), stdin: `${names.join('\n')}\n` }
  )
  const answers = stdout.toString('utf8').split('\n')
  return names.map((_, at) => {
    const match = /^([0-9a-f]{40,64}) ([a-z]+) (\d+)$/.exec(answers[at] ?? '')
    return match && { type: match[2]!, oid: match[1]!, bytes: Number(match[3]) }
  })
}

function parseBlobBatch(stdout: Buffer, oids: readonly string[]): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>()
  let offset = 0
  for (const oid of oids) {
    const headerEnd = stdout.indexOf(0x0a, offset)
    if (headerEnd === -1) {
      throw new Error('malformed_batch')
    }
    const header = stdout.toString('latin1', offset, headerEnd)
    offset = headerEnd + 1
    if (header === `${oid} missing`) {
      continue
    }
    const match = /^([0-9a-f]+) blob (\d+)$/.exec(header)
    if (!match || match[1] !== oid) {
      throw new Error('malformed_batch')
    }
    const end = offset + Number(match[2])
    if (end >= stdout.length) {
      throw new Error('malformed_batch')
    }
    blobs.set(oid, stdout.subarray(offset, end))
    offset = end + 1
  }
  return blobs
}

/** Reads committed content as stored: no filter, textconv or fetch runs. Skips missing objects. */
export async function* readGitBlobs(
  cwd: string,
  objects: readonly { oid: string; bytes: number }[],
  signal: AbortSignal
): AsyncGenerator<Map<string, Buffer>> {
  let batch: string[] = []
  let batchBytes = 0
  const flush = async () => {
    const oids = batch
    batch = []
    batchBytes = 0
    const { stdout } = await gitExecFileAsyncBuffer([...READ_ONLY_CONFIG, 'cat-file', '--batch'], {
      ...readOnlyGit(cwd, signal),
      stdin: `${oids.join('\n')}\n`,
      maxBuffer: BATCH_BYTES + SOURCE_SNAPSHOT_LIMITS.fileBytes + BATCH_OBJECTS * 128
    })
    return parseBlobBatch(stdout, oids)
  }
  for (const { oid, bytes } of objects) {
    if (batch.length > 0 && (batch.length >= BATCH_OBJECTS || batchBytes + bytes > BATCH_BYTES)) {
      yield await flush()
    }
    batch.push(oid)
    batchBytes += bytes
  }
  if (batch.length > 0) {
    yield await flush()
  }
}
