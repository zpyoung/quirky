import { isFolderRepo } from '../shared/repo-kind'
import type { Repo } from '../shared/repo-types'
import { isFullGitObjectId } from './git/commit-object-ref'
import { hasLocalWorktreeBaseRef } from './git/worktree-base-ref-probe'
import { getBaseRefDefault } from './git/repo'
import { resolveWorktreeCreateBase } from './worktree-create-base'

type RemoteTrackingBaseForPrefetch = {
  remote: string
  branch: string
  ref: string
  base: string
}

type WorktreeCreateBasePrefetchRuntime = {
  resolveRemoteTrackingBase: (
    repoPath: string,
    baseBranch: string
  ) => Promise<RemoteTrackingBaseForPrefetch | null>
  hasRemoteTrackingRef: (repoPath: string, base: RemoteTrackingBaseForPrefetch) => Promise<boolean>
  getOrStartRemoteTrackingBaseRefresh: (
    repoPath: string,
    base: RemoteTrackingBaseForPrefetch
  ) => Promise<{ ok: boolean }>
  fetchRemoteWithCache: (repoPath: string, remote: string) => Promise<void>
}

async function prefetchLocalWorktreeCreateBase(
  repo: Repo,
  baseBranch: string | undefined,
  runtime: WorktreeCreateBasePrefetchRuntime,
  prepareLocalCheckout: (base: string, beforeMaterialization?: Promise<void>) => void
): Promise<string | undefined> {
  const resolvedBaseBranch = await resolveWorktreeCreateBase({
    requestedBaseBranch: baseBranch,
    repoWorktreeBaseRef: repo.worktreeBaseRef,
    resolveDefaultBaseRef: () => getBaseRefDefault(repo.path),
    isBaseUsable: async (baseBranchCandidate) => {
      const remoteTrackingBase = await runtime.resolveRemoteTrackingBase(
        repo.path,
        baseBranchCandidate
      )
      if (remoteTrackingBase) {
        if (await runtime.hasRemoteTrackingRef(repo.path, remoteTrackingBase)) {
          return true
        }
        return hasLocalWorktreeBaseRef(repo.path, baseBranchCandidate)
      }
      return hasLocalWorktreeBaseRef(repo.path, baseBranchCandidate)
    }
  })
  if (!resolvedBaseBranch) {
    return undefined
  }
  if (
    isFullGitObjectId(resolvedBaseBranch) &&
    (await hasLocalWorktreeBaseRef(repo.path, resolvedBaseBranch))
  ) {
    return resolvedBaseBranch
  }
  const remoteTrackingBase = await runtime.resolveRemoteTrackingBase(repo.path, resolvedBaseBranch)
  if (remoteTrackingBase) {
    const hasTrackingRef = await runtime.hasRemoteTrackingRef(repo.path, remoteTrackingBase)
    if (hasTrackingRef || !(await hasLocalWorktreeBaseRef(repo.path, resolvedBaseBranch))) {
      const refresh = runtime.getOrStartRemoteTrackingBaseRefresh(repo.path, remoteTrackingBase)
      if (hasTrackingRef) {
        // Register during fetch, then materialize the settled base once; offline keeps its local tip.
        const beforeMaterialization = refresh.then(
          () => {},
          () => {}
        )
        prepareLocalCheckout(resolvedBaseBranch, beforeMaterialization)
      }
      await refresh
      return resolvedBaseBranch
    }
  }
  if (await hasLocalWorktreeBaseRef(repo.path, resolvedBaseBranch)) {
    // Why: hosted-review start points and local branch bases are already local; a broad remote fetch cannot make them fresher.
    return resolvedBaseBranch
  }

  // Why: same best-effort fallback create takes, on create's own fetch key, so a
  // create that lands here reuses this fetch instead of repeating it. A create
  // that instead resolves an exact remote base still queues behind it.
  await runtime.fetchRemoteWithCache(repo.path, 'origin')
  return resolvedBaseBranch
}

export async function prefetchWorktreeCreateBase(args: {
  repo: Repo
  baseBranch?: string
  runtime: WorktreeCreateBasePrefetchRuntime
  prepareCheckout?: (base: string, beforeMaterialization?: Promise<void>) => Promise<void>
}): Promise<string | undefined> {
  if (isFolderRepo(args.repo)) {
    return undefined
  }
  // An `ssh:` repo is not served here, so there is no ref store to warm.
  if (args.repo.connectionId) {
    return undefined
  }
  const prepareCheckout = args.prepareCheckout
  let preparation: Promise<void> | undefined
  const prepare = (base: string, beforeMaterialization?: Promise<void>): void => {
    if (!preparation && prepareCheckout) {
      preparation = Promise.resolve().then(() => prepareCheckout(base, beforeMaterialization))
    }
    void preparation?.catch(() => {})
  }
  try {
    const base = await prefetchLocalWorktreeCreateBase(
      args.repo,
      args.baseBranch,
      args.runtime,
      prepare
    )
    if (base) {
      prepare(base)
    }
    return base
  } finally {
    // Settle speculative work even if refresh fails; Create owns error reporting.
    await preparation?.catch(() => {})
  }
}
