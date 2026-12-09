import { realpath } from 'node:fs/promises'
import { posix } from 'node:path'
import { readGitCommandFailureStderr } from '../../shared/git-command-failure-text'
import { GitCommandTimeoutError } from '../../shared/git-command-timeout'
import { isShowRefNoMatchError } from '../../shared/git-show-ref-no-match'
import {
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal
} from '../../shared/worktree/removal'
import { removeMissingWorktreeRegistration } from './missing-worktree-registration-removal'
import { gitExecFileAsync } from './runner'
import { listWorktreesStrict } from './worktree-listing'
import {
  getErrorCode,
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type AddWorktreeOptions,
  type GitWorktreeExecOptions
} from './worktree-operation-options'
import { areWorktreePathsEqual } from './worktree-path-comparison'

const MISSING_REGISTERED_WORKTREE_ADD_PATTERN =
  /fatal: .* is a missing but already registered worktree;/
const MISSING_LOCKED_WORKTREE_ADD_PATTERN = /fatal: .* is a missing but locked worktree;/
const FULL_COMMIT_OID_PATTERN = /^[0-9a-f]{40,}$/i

function matchesWorktreeAddStderr(error: unknown, pattern: RegExp): boolean {
  if (error instanceof GitCommandTimeoutError) {
    return false
  }
  const stderr = readGitCommandFailureStderr(error)
  return stderr !== null && pattern.test(stderr)
}

/** The path with its nearest existing ancestor resolved through symlinks, as Git records it. */
async function resolveExistingAncestorRealpath(
  current: string,
  suffix: string[],
  fallback: string
): Promise<string> {
  try {
    const resolved = await realpath(current)
    return suffix.length > 0 ? posix.join(resolved, ...suffix) : resolved
  } catch (error) {
    const code = getErrorCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return fallback
    }
    const parent = posix.dirname(current)
    if (parent === current) {
      return fallback
    }
    suffix.unshift(posix.basename(current))
    return resolveExistingAncestorRealpath(parent, suffix, fallback)
  }
}

async function findRegisteredMissingWorktreePath(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<string | null> {
  const absolute = posix.resolve(repoPath, worktreePath)
  const resolvedTarget = await resolveExistingAncestorRealpath(absolute, [], absolute)
  const listed = await listWorktreesStrict(repoPath, { ...options, skipSparseDetection: true })
  const match = listed.find(
    (row) =>
      !row.isMainWorktree &&
      (areWorktreePathsEqual(row.path, resolvedTarget) ||
        areWorktreePathsEqual(row.path, worktreePath))
  )
  return match?.path ?? null
}

async function resolveExpectedBranchOid(
  repoPath: string,
  branchRef: string,
  expectedStart: string,
  cleanupOptions: GitWorktreeExecOptions
): Promise<string | null> {
  const execOptions = gitExecOptions(repoPath, cleanupOptions)
  try {
    const { stdout } = await gitExecFileAsync(
      ['log', '-g', '-n', '2', '--no-show-signature', '--format=%H%x09%gs', branchRef],
      execOptions
    )
    const entries = stdout
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0)
    if (entries.length === 1) {
      const [oid = '', subject = ''] = entries[0].split('\t')
      return FULL_COMMIT_OID_PATTERN.test(oid) &&
        subject === `branch: Created from ${expectedStart}`
        ? oid
        : null
    }
    if (entries.length > 1) {
      return null
    }
  } catch {
    // reflogs may be disabled; fall back to the requested start point below
  }
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', `${expectedStart}^{commit}`],
      execOptions
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}

/** Removes the branch a failed `git worktree add -b` left behind, only while it still sits on its start point. */
async function deleteStrayCreatedBranch(
  repoPath: string,
  branch: string,
  expectedStart: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  // an abort must not kill a ref write mid-lock
  const cleanupOptions: GitWorktreeExecOptions = options.wslDistro
    ? { wslDistro: options.wslDistro }
    : {}
  const execOptions = gitExecOptions(repoPath, cleanupOptions)
  const branchRef = `refs/heads/${branch}`
  try {
    await gitExecFileAsync(['show-ref', '--verify', '--quiet', '--', branchRef], execOptions)
  } catch (error) {
    if (isShowRefNoMatchError(error)) {
      return true
    }
    console.warn(`addWorktree: failed to inspect stray branch "${branch}" after failed add`, error)
    return false
  }
  const baseOid = await resolveExpectedBranchOid(repoPath, branchRef, expectedStart, cleanupOptions)
  if (!baseOid) {
    console.warn(
      `addWorktree: could not resolve base OID to safely delete stray branch "${branch}"`
    )
    return false
  }
  try {
    // compare-and-delete so a pre-existing branch with unique commits is never removed
    await gitExecFileAsync(['update-ref', '-d', branchRef, baseOid], execOptions)
    return true
  } catch (error) {
    console.warn(`addWorktree: failed to delete stray branch "${branch}" after failed add`, error)
    return false
  }
}

/** Clears one stale missing, unlocked registration after `git worktree add` fails on it, then retries once. */
export async function runWorktreeAddWithMissingRegistrationRecovery(args: {
  repoPath: string
  worktreePath: string
  branch: string
  effectiveBase: string | undefined
  addArgs: string[]
  options: AddWorktreeOptions
  admissionClass?: 'checkout'
  onStderr?: (stderrChunk: string) => void
}): Promise<void> {
  const { repoPath, worktreePath, branch, addArgs, options } = args
  const shouldClearStrayBranch =
    !options.checkoutExistingBranch && addArgs.includes('-b') && branch.length > 0
  const clearStrayBranch = (): Promise<boolean> =>
    deleteStrayCreatedBranch(repoPath, branch, args.effectiveBase ?? 'HEAD', options)
  const runGitWorktreeAdd = async (): Promise<void> => {
    await gitExecFileAsync(addArgs, {
      ...gitExecOptions(repoPath, options),
      ...(args.admissionClass ? { admissionClass: args.admissionClass } : {}),
      // resolved per call so a later override takes effect
      timeout: resolveWorktreeAddTimeoutMs(),
      ...(args.onStderr ? { onStderr: args.onStderr } : {})
    })
  }
  try {
    await runGitWorktreeAdd()
  } catch (firstError) {
    if (options.signal?.aborted) {
      throw firstError
    }
    if (matchesWorktreeAddStderr(firstError, MISSING_LOCKED_WORKTREE_ADD_PATTERN)) {
      if (shouldClearStrayBranch) {
        await clearStrayBranch()
      }
      throw firstError
    }
    if (!matchesWorktreeAddStderr(firstError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN)) {
      throw firstError
    }
    // `git worktree add -b` creates the branch before checking for a stale registration
    if (shouldClearStrayBranch && !(await clearStrayBranch())) {
      throw firstError
    }
    try {
      const registeredPath = await findRegisteredMissingWorktreePath(
        repoPath,
        worktreePath,
        options
      )
      if (!registeredPath) {
        throw firstError
      }
      await removeMissingWorktreeRegistration(repoPath, registeredPath, {
        ...options,
        force: false
      })
    } catch (cleanupError) {
      if (cleanupError === firstError) {
        throw firstError
      }
      const message = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
      if (
        options.signal?.aborted ||
        isLockedWorktreeRemovalError(message) ||
        isSubmoduleWorktreeRemovalRefusal(message)
      ) {
        throw cleanupError
      }
      console.warn(
        `addWorktree: failed to clear missing registration for ${worktreePath}`,
        cleanupError
      )
      throw firstError
    }
    try {
      await runGitWorktreeAdd()
    } catch (retryError) {
      if (
        shouldClearStrayBranch &&
        !options.signal?.aborted &&
        (matchesWorktreeAddStderr(retryError, MISSING_REGISTERED_WORKTREE_ADD_PATTERN) ||
          matchesWorktreeAddStderr(retryError, MISSING_LOCKED_WORKTREE_ADD_PATTERN))
      ) {
        await clearStrayBranch()
      }
      throw retryError
    }
  }
}
