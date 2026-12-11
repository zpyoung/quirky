import { spawnProcess } from '@quirky/process-host'
import type { ChildProcessHandle } from '@quirky/process-host/process-spec'
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { parsePorcelainV1Records, type PorcelainV1Record } from '../git/porcelain-v1-records'
import { gitExecFileAsync } from '../git/runner'
import { fileErrorCode } from './workstream-folder'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const MAX_CAPTURED_OUTPUT_CHARS = 512 * 1024
const TAIL_LINES = 8
const TAIL_CHARS = 800

export type ResolvedLocalWorkspace =
  | { kind: 'git'; path: string; repoId: string; branch: string | null }
  | { kind: 'folder'; path: string }

export type ShellCommandOutcome = {
  exitCode: number | null
  timedOut: boolean
  spawnError: boolean
  output: string
}

export function createUlid(nowMs: number = Date.now()): string {
  let time = ''
  let remaining = nowMs
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD.charAt(remaining % 32) + time
    remaining = Math.floor(remaining / 32)
  }
  const random = Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join('')
  return `${time}${random}`
}

export function canonicalWorkspaceId(value: string): string {
  const scope = parseWorkspaceKey(value)
  if (scope?.type === 'folder') {
    return `folder:${scope.folderWorkspaceId}`
  }
  return scope?.type === 'worktree' ? scope.worktreeId : value
}

export function formatOutputTail(output: string): string | null {
  const trimmed = stripAnsiEscapeSequences(output).trimEnd()
  if (!trimmed) {
    return null
  }
  const tail = trimmed.split(/\r?\n/).slice(-TAIL_LINES).join('\n')
  return tail.length > TAIL_CHARS ? tail.slice(-TAIL_CHARS) : tail
}

function appendCappedTail(existing: string, chunk: string): string {
  const combined = existing + chunk
  return combined.length > MAX_CAPTURED_OUTPUT_CHARS
    ? combined.slice(-MAX_CAPTURED_OUTPUT_CHARS)
    : combined
}

function killProcessGroup(child: ChildProcessHandle): ReturnType<typeof setTimeout> | null {
  const pid = child.pid
  if (!pid) {
    child.kill()
    return null
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    child.kill()
  }
  const forceKill = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // Process group already exited.
    }
  }, 2000)
  forceKill.unref?.()
  return forceKill
}

export async function runShellCommand(
  command: string,
  cwd: string,
  timeoutSeconds: number
): Promise<ShellCommandOutcome> {
  const { promise, resolve: finish } = Promise.withResolvers<ShellCommandOutcome>()
  let output = ''
  let timedOut = false
  let settled = false
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null

  const child = spawnProcess({
    program: '/bin/sh',
    args: ['-c', command],
    cwd,
    detached: true,
    env: process.env
  })

  const settle = (exitCode: number | null, spawnError: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    if (timeoutTimer) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
    if (forceKillTimer) {
      clearTimeout(forceKillTimer)
      forceKillTimer = null
    }
    finish({ exitCode, timedOut, spawnError, output })
  }

  timeoutTimer = setTimeout(() => {
    timedOut = true
    forceKillTimer = killProcessGroup(child)
  }, timeoutSeconds * 1000)

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    output = appendCappedTail(output, chunk)
  })
  child.stderr?.on('data', (chunk: string) => {
    output = appendCappedTail(output, chunk)
  })
  child.on('error', () => {
    settle(null, true)
  })
  child.on('close', (code) => {
    settle(timedOut || typeof code !== 'number' ? null : code, false)
  })

  return promise
}

export async function resolveMemberRelativeFile(
  memberPath: string,
  filePath: string
): Promise<{
  absPath: string
  gitRelPath: string
} | null> {
  if (!filePath || isAbsolute(filePath)) {
    return null
  }
  const resolvedRoot = resolve(memberPath)
  const absPath = resolve(resolvedRoot, filePath)
  const rel = relative(resolvedRoot, absPath)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null
  }

  let realRoot: string
  try {
    realRoot = await realpath(resolvedRoot)
  } catch {
    return null
  }

  const segments = rel.split(sep)
  let current = realRoot
  let deepestExisting = realRoot
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!
    current = join(current, segment)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink()) {
        return null
      }
      if (index < segments.length - 1 && !stats.isDirectory()) {
        return null
      }
      deepestExisting = current
    } catch (error) {
      if (fileErrorCode(error) === 'ENOENT') {
        break
      }
      return null
    }
  }

  try {
    const realExisting = await realpath(deepestExisting)
    const relFromRealRoot = relative(realRoot, realExisting)
    if (
      relFromRealRoot === '..' ||
      relFromRealRoot.startsWith(`..${sep}`) ||
      isAbsolute(relFromRealRoot)
    ) {
      return null
    }
  } catch {
    return null
  }

  return { absPath: join(realRoot, rel), gitRelPath: rel.split(sep).join('/') }
}

export async function readHeadOid(cwd: string): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd })
    return stdout.trim()
  } catch {
    return 'unborn'
  }
}

export async function readGitPorcelainRecords(cwd: string): Promise<PorcelainV1Record[]> {
  const { stdout } = await gitExecFileAsync(
    ['status', '--porcelain=v1', '--untracked-files=all', '-z'],
    { cwd }
  )
  return parsePorcelainV1Records(stdout)
}

export async function readGitFileAtHead(cwd: string, gitRelPath: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['show', `HEAD:${gitRelPath}`], { cwd })
    return stdout
  } catch {
    return null
  }
}

export async function readUtf8NoFollow(absPath: string): Promise<string> {
  const handle = await open(absPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}

export async function writeUtf8NoFollow(absPath: string, content: string): Promise<void> {
  const handle = await open(
    absPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o644
  )
  try {
    await handle.writeFile(content, 'utf8')
  } finally {
    await handle.close()
  }
}

export async function writeJsonAtomic(targetPath: string, value: unknown): Promise<void> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true })
  const tmpPath = join(dir, `.tmp-${createUlid()}.json`)
  try {
    await writeFile(tmpPath, JSON.stringify(value, null, 2), 'utf8')
    await rename(tmpPath, targetPath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function readFolderTreeFingerprint(folderPath: string): Promise<string> {
  const entries: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const dirents = await readdir(dir, { withFileTypes: true })
    dirents.sort((a, b) => a.name.localeCompare(b.name))
    for (const dirent of dirents) {
      if (dirent.name === '.git') {
        continue
      }
      const fullPath = join(dir, dirent.name)
      const rel = relative(folderPath, fullPath)
      if (dirent.isDirectory()) {
        await walk(fullPath)
      } else if (dirent.isFile()) {
        const info = await lstat(fullPath)
        entries.push(`${rel}:${info.size}:${info.mtimeMs}`)
      }
    }
  }
  await walk(folderPath).catch(() => undefined)
  return createHash('sha256').update(entries.join('\n'), 'utf8').digest('hex')
}

export async function countDiffLines(cwd: string, base: string): Promise<number | null> {
  try {
    const { stdout } = await gitExecFileAsync(['diff', '--numstat', `${base}...HEAD`], { cwd })
    let total = 0
    for (const line of stdout.split(/\r?\n/)) {
      if (!line) {
        continue
      }
      const [addedRaw, deletedRaw] = line.split('\t')
      const added = Number.parseInt(addedRaw ?? '', 10)
      const deleted = Number.parseInt(deletedRaw ?? '', 10)
      if (Number.isFinite(added)) {
        total += added
      }
      if (Number.isFinite(deleted)) {
        total += deleted
      }
    }
    return total
  } catch {
    return null
  }
}

export async function readGitMemberState(
  memberPath: string,
  base?: string
): Promise<{ head: string; treeFingerprint: string; diffLines: number | null }> {
  const head = await readHeadOid(memberPath)
  const { stdout: statusOut } = await gitExecFileAsync(
    ['status', '--porcelain=v1', '--untracked-files=all'],
    { cwd: memberPath }
  )
  const statusHash = createHash('sha256').update(statusOut, 'utf8').digest('hex')
  const diffLines = base ? await countDiffLines(memberPath, base) : null
  return {
    head,
    treeFingerprint: `${head}:${statusHash}`,
    diffLines
  }
}
export async function restoreGitMemberWrites(args: {
  userDataDir: string
  workstreamId: string | null
  memberPath: string
  headOid: string
  ignoredWrittenSet: ReadonlySet<string>
}): Promise<
  | { ok: true; newCheckWrittenPaths: { path: string; sha256: string }[] }
  | { ok: false; summary: string }
> {
  const recordsAfter = await readGitPorcelainRecords(args.memberPath)
  const trackedPaths: string[] = []
  const stagedNewPaths: string[] = []
  const untrackedPaths: string[] = []

  for (const record of recordsAfter) {
    if (record.xy === '??') {
      untrackedPaths.push(record.path)
    } else if (record.xy[0] === 'A') {
      stagedNewPaths.push(record.path)
    } else {
      trackedPaths.push(record.path)
    }
  }

  if (trackedPaths.length > 0) {
    const diffArgs =
      args.headOid === 'unborn'
        ? ['diff', '--', ...trackedPaths]
        : ['diff', 'HEAD', '--', ...trackedPaths]
    try {
      const { stdout: patch } = await gitExecFileAsync(diffArgs, { cwd: args.memberPath })
      if (patch.length > 0) {
        const patchDir = args.workstreamId
          ? join(args.userDataDir, 'workstream-pipelines', args.workstreamId, 'gate-restores')
          : join(args.userDataDir, 'workstream-pipelines', 'peer-gate-restores')
        await mkdir(patchDir, { recursive: true })
        await writeFile(join(patchDir, `${createUlid()}.patch`), patch, 'utf8')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        summary: `Failed to capture recovery patch before restoring tracked files; leaving worktree untouched (${message}).`
      }
    }
    const checkoutArgs =
      args.headOid === 'unborn'
        ? ['checkout', '--', ...trackedPaths]
        : ['checkout', 'HEAD', '--', ...trackedPaths]
    try {
      await gitExecFileAsync(checkoutArgs, { cwd: args.memberPath })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        summary: `Failed to restore tracked member changes after saving recovery patch (${message}).`
      }
    }
  }

  if (stagedNewPaths.length > 0) {
    try {
      await gitExecFileAsync(['reset', 'HEAD', '--', ...stagedNewPaths], { cwd: args.memberPath })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        summary: `Failed to unstage check-created paths (${message}).`
      }
    }
    untrackedPaths.push(...stagedNewPaths)
  }

  const newCheckWrittenPaths: { path: string; sha256: string }[] = []
  for (const relPath of untrackedPaths) {
    try {
      const content = await readFile(join(args.memberPath, relPath))
      const sha256 = createHash('sha256').update(content).digest('hex')
      if (!args.ignoredWrittenSet.has(`${relPath}\0${sha256}`)) {
        newCheckWrittenPaths.push({ path: relPath, sha256 })
      }
    } catch {
      // Ignore unreadable untracked entries.
    }
  }
  return { ok: true, newCheckWrittenPaths }
}
