import { lstat, opendir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isPathInsideOrEqual } from '../shared/cross-platform-path'
import { isDefinitiveAbsence } from '../shared/definitive-filesystem-absence'
import { abortSignalWithTimeout } from './lib/abort-signal-with-timeout'
import type { WorktreeAtRiskLocalFiles } from '../shared/worktree-at-risk-local-files'
import { gitOptionalLocksDisabledEnv } from './git/command-runner/git-process-env'
import type { GitRuntimeOptions } from './git/git-runtime-options'
import { gitStreamStdout } from './git/command-runner/git-stream-stdout'
import { createAbortError } from './git/command-runner/abort-error'
import { isRegenerableEntry, isRegenerablePath } from './regenerable-local-paths'

// --directory collapses wholly ignored directories (node_modules/) into one row.
const LIST_IGNORED_ARGS = [
  'ls-files',
  '-z',
  '--others',
  '--ignored',
  '--exclude-standard',
  '--directory',
  '--no-empty-directory'
]
const DEFAULT_DEADLINE_MS = 8_000
const MAX_LISTED_PATHS = 5_000
const MAX_VISITED_ENTRIES = 1_000
const MAX_COMPARED_BYTES = 32 * 1024 * 1024
const MAX_COMPARED_FILE_BYTES = 4 * 1024 * 1024
const SAMPLE_PATH_LIMIT = 3
const MAX_RETURNED_PATHS = 200

/** saved: a copy survives removal; unsaved: removal loses it; unknown: a budget or deadline cut the check. */
type EntryVerdict = 'saved' | 'unsaved' | 'unknown'
type ComparisonBudget = {
  entries: number
  bytes: number
  signal: AbortSignal
  worktreeRealPath: string
}

/**
 * Ignored files `git worktree remove` would delete that the main checkout has no identical copy of.
 * Regenerable output and symlinks are never at risk; the git listing and the file comparisons each get the deadline.
 */
export async function readWorktreeAtRiskLocalFiles(args: {
  worktreePath: string
  /** Identical copies here are recoverable; null counts every ignored file. */
  mainCheckoutPath: string | null
  gitOptions?: GitRuntimeOptions
  deadlineMs?: number
}): Promise<WorktreeAtRiskLocalFiles> {
  const parentSignal = args.gitOptions?.signal
  if (parentSignal?.aborted) {
    throw createAbortError()
  }
  const deadlineMs = args.deadlineMs ?? DEFAULT_DEADLINE_MS
  // Git's own timer starts after admission, so queueing behind other git work cannot cut the listing short.
  const listing = await listIgnoredPaths(args.worktreePath, args.gitOptions, deadlineMs)
  const signal = abortSignalWithTimeout(parentSignal, deadlineMs)
  // File reads cannot all take a signal; racing the deadline keeps a stalled mount from hanging the scan.
  const deadline = new Promise<'unknown'>((resolve) => {
    if (signal.aborted) {
      resolve('unknown')
    }
    signal.addEventListener('abort', () => resolve('unknown'), { once: true })
  })
  const expanded = await Promise.race([
    expandIgnoredHuskyDirectory(listing.paths, args.worktreePath, signal),
    deadline
  ])
  const listedPaths = expanded === 'unknown' ? listing.paths : expanded.paths
  const listingComplete = listing.complete && expanded !== 'unknown' && expanded.complete
  if (signal.aborted) {
    if (parentSignal?.aborted) {
      throw createAbortError()
    }
    // With a main checkout, only compared paths are at risk; the rest stay unverified.
    return summarizeAtRiskPaths(args.mainCheckoutPath === null ? listedPaths : [], false)
  }
  if (args.mainCheckoutPath === null) {
    return summarizeAtRiskPaths(listedPaths, listingComplete)
  }
  const worktreeRealPath = await Promise.race([
    realpath(args.worktreePath).catch(() => args.worktreePath),
    deadline
  ])
  const budget: ComparisonBudget = {
    entries: MAX_VISITED_ENTRIES,
    bytes: MAX_COMPARED_BYTES,
    signal,
    worktreeRealPath: worktreeRealPath === 'unknown' ? args.worktreePath : worktreeRealPath
  }
  const atRiskPaths: string[] = []
  let unverified = false
  for (const relativePath of listedPaths) {
    if (!hasBudgetLeft(budget)) {
      unverified = true
      break
    }
    const verdict = relativePath.startsWith('.husky/_/')
      ? 'unsaved'
      : await Promise.race([
          readEntryVerdict(
            join(args.worktreePath, relativePath),
            join(args.mainCheckoutPath, relativePath),
            budget
          ),
          deadline
        ])
    if (verdict === 'unsaved') {
      atRiskPaths.push(relativePath)
    } else if (verdict === 'unknown') {
      unverified = true
    }
  }
  if (parentSignal?.aborted) {
    throw createAbortError()
  }
  return summarizeAtRiskPaths(atRiskPaths, listingComplete && !unverified)
}

async function expandIgnoredHuskyDirectory(
  paths: string[],
  worktreePath: string,
  signal: AbortSignal
): Promise<{ paths: string[]; complete: boolean }> {
  const isHuskyDirectory = (relativePath: string): boolean =>
    relativePath === '.husky/' ||
    (relativePath.startsWith('.husky/_/') && relativePath.endsWith('/'))
  const directories = paths
    .filter(isHuskyDirectory)
    .map((relativePath) => relativePath.slice(0, -1))
  if (directories.length === 0) {
    return { paths, complete: true }
  }
  const expanded = paths.filter((relativePath) => !isHuskyDirectory(relativePath))
  try {
    let visited = 0
    while (directories.length > 0) {
      const relativeDirectory = directories.pop()
      if (!relativeDirectory || signal.aborted) {
        return { paths: expanded, complete: false }
      }
      const directory = join(worktreePath, relativeDirectory)
      const info = await lstat(directory)
      if (info.isSymbolicLink()) {
        continue
      }
      for await (const child of await opendir(directory)) {
        visited += 1
        if (signal.aborted || visited > MAX_VISITED_ENTRIES) {
          return { paths: expanded, complete: false }
        }
        const relativePath = `${relativeDirectory}/${child.name}`
        if (relativeDirectory === '.husky' && child.name !== '_') {
          if (!isRegenerableEntry(child.name, child.isDirectory())) {
            expanded.push(`${relativePath}${child.isDirectory() ? '/' : ''}`)
          }
        } else if (child.isDirectory()) {
          directories.push(relativePath)
        } else if (!child.isFile() || !isRegenerablePath(relativePath)) {
          expanded.push(relativePath)
        }
      }
    }
    return { paths: expanded, complete: true }
  } catch {
    return { paths: expanded, complete: false }
  }
}

async function listIgnoredPaths(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  timeoutMs: number
): Promise<{ paths: string[]; complete: boolean }> {
  const paths: string[] = []
  const addPath = (relativePath: string): boolean => {
    if (relativePath.length > 0 && !isRegenerablePath(relativePath)) {
      paths.push(relativePath)
    }
    return paths.length >= MAX_LISTED_PATHS
  }
  let carry = ''
  try {
    const result = await gitStreamStdout(LIST_IGNORED_ARGS, {
      cwd: worktreePath,
      admissionTier: options.admissionTier ?? 'background',
      env: gitOptionalLocksDisabledEnv(),
      ...(options.signal ? { signal: options.signal } : {}),
      timeoutMs,
      onStdout: (chunk) => {
        const records = (carry + chunk).split('\0')
        carry = records.pop() ?? ''
        return records.some(addPath)
      }
    })
    if (!result.stoppedEarly && carry.length > 0) {
      addPath(carry)
    }
    return { paths, complete: !result.stoppedEarly }
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    // A deadline, byte cap or git failure leaves the unlisted rest unknown, never safe.
    return { paths, complete: false }
  }
}

async function readEntryVerdict(
  worktreeEntry: string,
  mainEntry: string,
  budget: ComparisonBudget
): Promise<EntryVerdict> {
  if (!spendBudgetEntry(budget)) {
    return 'unknown'
  }
  let info
  try {
    info = await lstat(worktreeEntry)
  } catch {
    // Git or the directory walk just saw it; a miss means a race or a path UTF-8 decoding mangled.
    return 'unknown'
  }
  // Removal unlinks a symlink without touching its target.
  if (info.isSymbolicLink()) {
    return 'saved'
  }
  if (info.isDirectory()) {
    return readDirectoryVerdict(worktreeEntry, mainEntry, budget)
  }
  return info.isFile() ? readFileVerdict(worktreeEntry, info.size, mainEntry, budget) : 'saved'
}

async function readDirectoryVerdict(
  worktreeDirectory: string,
  mainDirectory: string,
  budget: ComparisonBudget
): Promise<EntryVerdict> {
  try {
    // Streamed so a huge directory costs at most the entry budget.
    for await (const child of await opendir(worktreeDirectory)) {
      if (isRegenerableEntry(child.name, child.isDirectory())) {
        if (!spendBudgetEntry(budget)) {
          return 'unknown'
        }
        continue
      }
      const verdict = await readEntryVerdict(
        join(worktreeDirectory, child.name),
        join(mainDirectory, child.name),
        budget
      )
      if (verdict !== 'saved') {
        return verdict
      }
    }
    return 'saved'
  } catch {
    return 'unknown'
  }
}

async function readFileVerdict(
  worktreeFile: string,
  size: number,
  mainFile: string,
  budget: ComparisonBudget
): Promise<EntryVerdict> {
  let resolvedMainFile
  try {
    resolvedMainFile = await realpath(mainFile)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'unsaved' : 'unknown'
  }
  // A main-checkout symlink into this worktree is no copy: removal deletes what it points at.
  if (isPathInsideOrEqual(budget.worktreeRealPath, resolvedMainFile)) {
    return 'unsaved'
  }
  try {
    const mainInfo = await stat(resolvedMainFile)
    if (!mainInfo.isFile() || mainInfo.size !== size) {
      return 'unsaved'
    }
    if (size > MAX_COMPARED_FILE_BYTES || size * 2 > budget.bytes) {
      return 'unknown'
    }
    budget.bytes -= size * 2
    const [worktreeContent, mainContent] = await Promise.all([
      readFile(worktreeFile, { signal: budget.signal }),
      readFile(resolvedMainFile, { signal: budget.signal })
    ])
    return worktreeContent.equals(mainContent) ? 'saved' : 'unsaved'
  } catch {
    return 'unknown'
  }
}

function spendBudgetEntry(budget: ComparisonBudget): boolean {
  budget.entries -= 1
  return budget.entries >= 0 && !budget.signal.aborted
}

function hasBudgetLeft(budget: ComparisonBudget): boolean {
  return budget.entries > 0 && !budget.signal.aborted
}

function summarizeAtRiskPaths(
  paths: readonly string[],
  complete: boolean
): WorktreeAtRiskLocalFiles {
  const rank = (relativePath: string): number => (/(^|\/)\.env[^/]*\/?$/.test(relativePath) ? 0 : 1)
  const sorted = [...paths].sort(
    (left, right) =>
      rank(left) - rank(right) ||
      left.split('/').length - right.split('/').length ||
      left.localeCompare(right)
  )
  return {
    count: paths.length,
    samplePaths: sorted.slice(0, SAMPLE_PATH_LIMIT),
    paths: sorted.slice(0, MAX_RETURNED_PATHS),
    complete
  }
}
