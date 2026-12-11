import {
  parsePRKey,
  prKeyFromRef,
  prKeyFromUrl,
  type BotPRKey
} from '../../../shared/bots/bot-pr-events'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { isLocalGitRepo, type BotPRRepo, type BotPRWorktree } from './bot-pr-worktrees'

/** A PR as the bot verbs act on it: its repo here, a fresh read, and the local worktrees on it. */
export type ResolvedBotPR = {
  key: BotPRKey
  number: number
  repo: BotPRRepo
  pr: PRInfo
  /** Local git worktrees whose linked or cached PR is this one, or whose branch is its head; by id. */
  worktrees: BotPRWorktree[]
}

export type BotPRResolveDeps = {
  repos(): readonly BotPRRepo[]
  worktrees(): Promise<BotPRWorktree[]>
  /** The GitHub repository a repo's origin names, or null when it isn't on GitHub. */
  repoSlug(repo: BotPRRepo): Promise<{ host?: string; owner: string; repo: string } | null>
  readPR(repo: BotPRRepo, number: number): Promise<PRInfo | null>
}

function slugKeyPrefix(slug: { host?: string; owner: string; repo: string }): string {
  return `https://${(slug.host ?? 'github.com').toLowerCase()}/${slug.owner.toLowerCase()}/${slug.repo.toLowerCase()}/pull/`
}

/**
 * Resolves a PR reference to a registered local git repo and its worktrees, reading the PR fresh.
 * Null when the reference isn't a PR, no repo here holds it, or the read names a different PR.
 * Folder workspaces and remote hosts are never resolved.
 */
export async function resolveBotPR(
  deps: BotPRResolveDeps,
  ref: string
): Promise<ResolvedBotPR | null> {
  const key = prKeyFromRef(ref)
  const parts = key === null ? null : parsePRKey(key)
  if (key === null || parts === null) {
    return null
  }
  const repos = deps.repos().filter(isLocalGitRepo)
  const worktrees = await deps.worktrees()
  const cachedOn = worktrees.find(
    (worktree) => worktree.cachedPR !== null && prKeyFromUrl(worktree.cachedPR.url) === key
  )
  let repo = repos.find((candidate) => candidate.id === cachedOn?.repoId) ?? null
  if (repo === null) {
    for (const candidate of repos) {
      const slug = await deps.repoSlug(candidate)
      if (slug !== null && key.startsWith(slugKeyPrefix(slug))) {
        repo = candidate
        break
      }
    }
  }
  if (repo === null) {
    return null
  }
  const pr = await deps.readPR(repo, parts.number)
  if (pr === null || prKeyFromUrl(pr.url) !== key) {
    return null
  }
  const owning = worktrees
    .filter(
      (worktree) =>
        worktree.repoId === repo.id &&
        (worktree.linkedPRNumber === parts.number ||
          (worktree.cachedPR !== null && prKeyFromUrl(worktree.cachedPR.url) === key) ||
          (pr.headRefName !== undefined && worktree.branch === pr.headRefName))
    )
    .toSorted((a, b) => a.id.localeCompare(b.id))
  return { key, number: parts.number, repo, pr, worktrees: owning }
}
