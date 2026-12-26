import { basename } from 'node:path'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { Repo } from '../../shared/repo-types'
import type { SetupRunPolicy } from '../../shared/quirky-yaml-hook-types'
import { getEffectiveSetupRunPolicy } from '../effective-hook-config'
import { errorMessage } from './loop-agent-session'
import type { RaceSetupOutcome } from './loop-race-records'

export type RaceSetupResult = { ready: RaceSetupOutcome } | { failed: string }

/** A worktree as the host lists it. `marker` says which row of a race asked for it. */
export type ListedRaceWorktree = { worktreeId: string; path: string; marker: string }

export type CreatedRaceWorktree = {
  worktreeId: string
  path: string
  head: string | null
  /** Resolves once the repository's setup script ended; rejects when `signal` aborts. */
  awaitSetup(signal: AbortSignal): Promise<RaceSetupResult>
}

/** How the host makes and removes the worktrees of a race. */
export type RaceWorktrees = {
  create(args: {
    /** The loop's own workspace. */
    parentWorktreeId: string
    marker: string
    name: string
    displayName: string
    commit: string
  }): Promise<CreatedRaceWorktree>
  /** Every worktree beside the loop's own workspace. */
  list(parentWorktreeId: string): Promise<ListedRaceWorktree[]>
  /** `pending` while the host still deletes it. `confirm` throws to refuse, right before the delete. */
  remove(
    worktreeId: string,
    confirm: () => Promise<void>
  ): Promise<'removed' | 'pending' | { kept: string }>
}

type CreatedWorktree = Pick<
  Awaited<ReturnType<QuirkyRuntimeService['createManagedWorktree']>>,
  'setupReceipt' | 'setupTrustMismatch' | 'warning'
> & { worktree: { id: string; path: string; head?: string; git?: { head?: string } } }

/** The part of the host's runtime that makes and removes worktrees. */
export type RaceWorktreeRuntime = Pick<
  QuirkyRuntimeService,
  'removeManagedWorktree' | 'forceDeletePreservedBranch' | 'waitForSetupTerminalCompletion'
> & {
  createManagedWorktree(
    args: Parameters<QuirkyRuntimeService['createManagedWorktree']>[0]
  ): Promise<CreatedWorktree>
  listManagedWorktrees(
    repoSelector: string,
    limit: number
  ): Promise<{ worktrees: { id: string; path: string; comment: string }[] }>
}

/** Shown with the worktree wherever it is listed, until it is removed. */
const COMMENT = 'Quirky made this worktree for a race and removes it afterwards.'

export function raceComment(marker: string): string {
  return `${COMMENT}\n${marker}`
}

/** Empty for a comment somebody wrote or changed. */
function markerIn(comment: string): string {
  const [text, marker = '', ...rest] = comment.split('\n')
  return text === COMMENT && rest.length === 0 ? marker : ''
}

/**
 * Removing a worktree keeps a branch with commits of its own, and here that is every one, because it
 * starts from a commit of the loop's unsaved files.
 */
async function deleteOwnBranch(
  runtime: Pick<RaceWorktreeRuntime, 'forceDeletePreservedBranch'>,
  worktreeId: string,
  { branchName, head }: { branchName: string; head?: string }
): Promise<void> {
  const isOwn = branchName.split('/').at(-1) === basename(worktreeId)
  if (!isOwn || !head) {
    return
  }
  try {
    await runtime.forceDeletePreservedBranch(`id:${worktreeId}`, branchName, head)
  } catch (error) {
    console.warn('[loops] could not delete the branch of a race worktree:', errorMessage(error))
  }
}

/**
 * Whether a new worktree of the loop's repository runs its setup, exactly as the create decides it.
 * Null for a folder workspace, which has no repository here even when its folder is one.
 */
export function setupPolicyIn(
  repos: { getRepo(id: string): Repo | undefined },
  worktreeId: string
): SetupRunPolicy | null {
  const repo = repos.getRepo(getRepoIdFromWorktreeId(worktreeId))
  return repo ? getEffectiveSetupRunPolicy(repo) : null
}

async function setupResult(
  runtime: Pick<RaceWorktreeRuntime, 'waitForSetupTerminalCompletion'>,
  { setupReceipt, setupTrustMismatch, warning }: CreatedWorktree,
  signal: AbortSignal
): Promise<RaceSetupResult> {
  if (setupTrustMismatch) {
    return { failed: 'its setup commands are not the ones that were approved' }
  }
  // a repository set to skip its setup warns too, but commands nobody approved turn the request into `skip`
  if (setupReceipt?.state === 'skipped' && setupReceipt.requested !== 'skip') {
    return { ready: 'off' }
  }
  if (warning) {
    return { failed: warning }
  }
  if (!setupReceipt || setupReceipt.state === 'not_configured') {
    return { ready: 'none' }
  }
  if (setupReceipt.state !== 'running' || !setupReceipt.terminalHandle) {
    return { failed: 'its setup script could not be followed to its end' }
  }
  try {
    const { exitCode } = await runtime.waitForSetupTerminalCompletion(
      setupReceipt.terminalHandle,
      signal
    )
    return exitCode === 0
      ? { ready: 'ran' }
      : { failed: `its setup script ended with ${exitCode ?? 'no exit code'}` }
  } catch (error) {
    signal.throwIfAborted()
    return { failed: `its setup script could not be followed: ${errorMessage(error)}` }
  }
}

export function createRaceWorktrees(runtime: RaceWorktreeRuntime): RaceWorktrees {
  return {
    create: async ({ parentWorktreeId, marker, name, displayName, commit }) => {
      const created = await runtime.createManagedWorktree({
        repoSelector: `id:${getRepoIdFromWorktreeId(parentWorktreeId)}`,
        name,
        baseBranch: commit,
        comment: raceComment(marker),
        displayName,
        displayNameKind: 'user',
        runHooks: false,
        // not `run`, which would override a repository set to skip its setup
        setupDecision: 'inherit',
        awaitTerminalProvisioning: true,
        observeSetupCompletion: true,
        // the commands of default tabs would run once per worker, and could change its files
        opensNoTabs: true,
        // a link would let every worker, every check and the loop itself write into one folder
        copiesLinkedPaths: true,
        activate: false,
        lineage: { parentWorktree: `id:${parentWorktreeId}` }
      })
      return {
        worktreeId: created.worktree.id,
        path: created.worktree.path,
        head: created.worktree.git?.head ?? created.worktree.head ?? null,
        awaitSetup: (signal) => setupResult(runtime, created, signal)
      }
    },
    list: async (parentWorktreeId) => {
      const { worktrees } = await runtime.listManagedWorktrees(
        `id:${getRepoIdFromWorktreeId(parentWorktreeId)}`,
        Number.MAX_SAFE_INTEGER
      )
      return worktrees.map(({ id, path, comment }) => ({
        worktreeId: id,
        path,
        marker: markerIn(comment)
      }))
    },
    remove: async (worktreeId, confirm) => {
      try {
        // forced because its files are saved by now, and without the owner's archive script
        const { removing, preservedBranch } = await runtime.removeManagedWorktree(
          `id:${worktreeId}`,
          {
            force: true,
            waitForBackgroundRemoval: true,
            confirmBeforeTeardown: confirm
          }
        )
        if (removing) {
          return 'pending'
        }
        if (preservedBranch) {
          await deleteOwnBranch(runtime, worktreeId, preservedBranch)
        }
        return 'removed'
      } catch (error) {
        return { kept: `it could not be removed: ${errorMessage(error)}` }
      }
    }
  }
}
