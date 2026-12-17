import type { ChildProcess } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { runProcess, spawnProcess } from '@quirky/process-host'
import { forceTerminateProcessTree } from '@quirky/process-host/process-tree-termination'
import type { ActivationExecutor } from './activation-executors'
import {
  createIsolatedBuildExecutor,
  type IsolatedBuildBaselineState,
  type IsolatedBuildDeps,
  type IsolatedBuildOverlay,
  type IsolatedBuildProcessResult,
  type IsolatedBuildSpawn
} from './isolated-build'

const PLAN_DIRECTORY_ID_LENGTH = 12
const KILL_SETTLE_FALLBACK_MS = 5_000
const GIT_READ_TIMEOUT_MS = 30_000
const GIT_READ_MAX_BYTES = 16 * 1024 * 1024
const FULL_SHA = /^[0-9a-f]{40}$/u

export type DesktopIsolatedBuildOptions = {
  coordinatorSourceRoot: (bindingId: string) => string | undefined
  signal?: AbortSignal
  report: (line: string) => void
  /** Plan-approved dependency additions; none unless the plan carries them. */
  approvedDependencies?: IsolatedBuildDeps['approvedDependencies']
  /**
   * Parent of every build directory. It must stay outside Application Support and short: the
   * script refuses installed profile locations, and the profile's runtime sockets must fit the
   * macOS socket path limit.
   */
  buildsRoot?: string
  installedCommit?: string
}

/** Wires the isolated build route to this app's real processes, baseline files and build constants. */
export function createDesktopIsolatedBuildExecutor(
  options: DesktopIsolatedBuildOptions
): ActivationExecutor {
  return createIsolatedBuildExecutor(createDesktopIsolatedBuildDeps(options))
}

export function createDesktopIsolatedBuildDeps(
  options: DesktopIsolatedBuildOptions
): IsolatedBuildDeps {
  const buildsRoot = options.buildsRoot ?? join(homedir(), '.quirky-builds')
  return {
    // the app binary is Electron, which runs a script as plain Node only with this flag
    nodePath: process.execPath,
    installedCommit: options.installedCommit ?? (QUIRKY_BUILD_COMMIT || undefined),
    sourceRoot: options.coordinatorSourceRoot,
    prepareOutputDir: (planId) => createFreshBuildDirectory(buildsRoot, planId),
    outputPath: (planId) => buildDirectoryPath(buildsRoot, planId),
    readBaselineState: readGitBaselineState,
    verifyDigestManifest: verifyBaselineDigests,
    writeOverlayManifest,
    spawn: spawnIsolatedBuildProcess,
    readGitHead,
    report: options.report,
    signal: options.signal,
    approvedDependencies: options.approvedDependencies
  }
}

function buildDirectoryPath(buildsRoot: string, planId: string): string {
  return join(buildsRoot, planId.slice(0, PLAN_DIRECTORY_ID_LENGTH))
}

/** A new owner-only directory for one plan; any earlier build of the same plan is replaced. */
function createFreshBuildDirectory(buildsRoot: string, planId: string): string {
  const directory = buildDirectoryPath(buildsRoot, planId)
  rmSync(directory, { recursive: true, force: true })
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return directory
}

async function writeOverlayManifest(
  path: string,
  overlays: readonly IsolatedBuildOverlay[]
): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(overlays)}\n`, { mode: 0o600 })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}

async function resolveGitDirectory(checkout: string): Promise<string | undefined> {
  const dotGit = join(checkout, '.git')
  try {
    if ((await stat(dotGit)).isDirectory()) {
      return dotGit
    }
  } catch {
    return undefined
  }
  const pointer = /^gitdir: (.+)$/mu.exec((await readIfPresent(dotGit)) ?? '')
  return pointer ? resolve(checkout, pointer[1].trim()) : undefined
}

async function resolveRef(gitDirectory: string, ref: string): Promise<string | undefined> {
  // a linked worktree keeps its branch refs and packed-refs in the common directory
  const common = (await readIfPresent(join(gitDirectory, 'commondir')))?.trim()
  const directories = common ? [gitDirectory, resolve(gitDirectory, common)] : [gitDirectory]
  for (const directory of directories) {
    const loose = (await readIfPresent(join(directory, ref)))?.trim()
    if (loose && FULL_SHA.test(loose)) {
      return loose
    }
    const packed = await readIfPresent(join(directory, 'packed-refs'))
    for (const line of packed?.split('\n') ?? []) {
      const [sha, name] = line.trim().split(' ')
      if (name === ref && FULL_SHA.test(sha)) {
        return sha
      }
    }
  }
  return undefined
}

/** HEAD commit of a Git checkout or linked worktree, read from files without running git. */
export async function readGitHead(checkout: string): Promise<string | undefined> {
  const gitDirectory = await resolveGitDirectory(checkout)
  const head = gitDirectory ? (await readIfPresent(join(gitDirectory, 'HEAD')))?.trim() : undefined
  if (!gitDirectory || !head) {
    return undefined
  }
  if (FULL_SHA.test(head)) {
    return head
  }
  return head.startsWith('ref: ') ? resolveRef(gitDirectory, head.slice('ref: '.length)) : undefined
}

/**
 * Runs the build script under the Electron binary as plain Node, streaming each output line.
 * The process leads its own group so a timeout or abort kills the whole build tree.
 */
export function spawnIsolatedBuildProcess(
  request: IsolatedBuildSpawn
): Promise<IsolatedBuildProcessResult> {
  return new Promise((settle) => {
    if (request.signal.aborted) {
      settle({ exitCode: null, timedOut: false })
      return
    }
    let timedOut = false
    let settled = false
    let child: ChildProcess
    const finish = (exitCode: number | null): void => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        request.signal.removeEventListener('abort', stop)
        settle({ exitCode, timedOut })
      }
    }
    function stop(): void {
      void forceTerminateProcessTree(child)
        .catch(() => false)
        .then(() => setTimeout(() => finish(null), KILL_SETTLE_FALLBACK_MS).unref())
    }
    try {
      child = spawnProcess({
        program: request.command,
        args: request.args,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      request.onLine(`ISOLATED_BUILD_ERROR The build could not start: ${describeError(error)}`)
      settle({ exitCode: null, timedOut: false })
      return
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, request.timeoutMs)
    timer.unref()
    request.signal.addEventListener('abort', stop, { once: true })
    for (const stream of [child.stdout, child.stderr]) {
      if (stream) {
        createInterface({ input: stream }).on('line', request.onLine)
      }
    }
    child.once('error', (error) => {
      request.onLine(`ISOLATED_BUILD_ERROR The build could not start: ${describeError(error)}`)
      finish(null)
    })
    child.once('close', (code) => finish(code))
  })
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function runGit(checkout: string, args: readonly string[]): Promise<string | undefined> {
  // fsmonitor and optional locks are disabled so reading status never executes repo-configured hooks
  const result = await runProcess({
    program: 'git',
    args: ['-c', 'core.fsmonitor=false', '--no-optional-locks', ...args],
    cwd: checkout,
    timeoutMs: GIT_READ_TIMEOUT_MS,
    maxOutputBytes: GIT_READ_MAX_BYTES
  })
  return result.code === 0 && !result.timedOut && !result.outputTruncated
    ? result.stdout
    : undefined
}

/**
 * HEAD and every modified, staged or untracked path of a Git baseline, read by running git only.
 * Undefined when the folder is not a readable Git checkout. A rename or copy reports both paths.
 */
export async function readGitBaselineState(
  checkout: string
): Promise<IsolatedBuildBaselineState | undefined> {
  const head = (await runGit(checkout, ['rev-parse', 'HEAD']))?.trim()
  const status = await runGit(checkout, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  if (head === undefined || status === undefined) {
    return undefined
  }
  const fields = status.split('\0')
  const dirtyPaths: string[] = []
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]
    if (field.length < 4) {
      continue
    }
    dirtyPaths.push(field.slice(3))
    if (field[0] === 'R' || field[0] === 'C' || field[1] === 'R' || field[1] === 'C') {
      index += 1
      if (fields[index]) {
        dirtyPaths.push(fields[index])
      }
    }
  }
  return { head, dirtyPaths }
}

/** True only when every file the manifest lists is present in the checkout with the listed sha256. */
export async function verifyBaselineDigests(
  checkout: string,
  manifestPath: string
): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
    const files =
      typeof parsed === 'object' && parsed !== null && 'files' in parsed ? parsed.files : parsed
    if (typeof files !== 'object' || files === null) {
      return false
    }
    const entries = Object.entries(files)
    if (!entries.some(([file]) => file === 'config/scripts/local-modules-isolated-build.mjs')) {
      return false
    }
    for (const [file, digest] of entries) {
      if (typeof digest !== 'string' || isAbsolute(file) || normalize(file).startsWith('..')) {
        return false
      }
      const actual = createHash('sha256')
        .update(await readFile(join(checkout, file)))
        .digest('hex')
      if (actual !== digest) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}
