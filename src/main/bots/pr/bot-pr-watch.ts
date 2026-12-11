import {
  BOT_PR_WATCH_INTERVAL_MS,
  BOT_PR_WATCH_MAX_PER_TICK,
  BOT_PR_WATCH_RECENT_ACTIVITY_MS
} from '../../../shared/bots/bot-limits'
import type { GitHubPRRefreshCandidate } from '../../../shared/github/pull-request-refresh-types'
import { isViewer } from './bot-pr-viewer'
import type { BotPRRepo, BotPRWorktree } from './bot-pr-worktrees'

export type BotPRWatchDeps = {
  /** True while some runnable bot has the Pull requests channel on. */
  hasWatchingBot(): boolean
  worktrees(): Promise<BotPRWorktree[]>
  repos(): readonly BotPRRepo[]
  viewerLogin(): Promise<string | null>
  /** Puts one candidate in the shared refresh queue as `watched`, inside the background budget. */
  enqueue(candidate: GitHubPRRefreshCandidate, repo: BotPRRepo): void
  now?: () => number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

type WatchTier = 'mine' | 'recent' | 'discovery'

function watchTier(worktree: BotPRWorktree, viewer: string | null, now: number): WatchTier | null {
  if (worktree.isMainWorktree) {
    return null
  }
  const pr = worktree.cachedPR
  if (pr !== null) {
    if (pr.state === 'closed' || pr.state === 'merged') {
      return null
    }
    if (isViewer(pr.authorLogin, viewer)) {
      return 'mine'
    }
    // someone else's PR is never watched; an author the cache predates is found by discovery
    if (pr.authorLogin != null) {
      return null
    }
  }
  return now - worktree.lastActivityAt < BOT_PR_WATCH_RECENT_ACTIVITY_MS ? 'recent' : 'discovery'
}

/**
 * The worktrees one tick refreshes: at most `BOT_PR_WATCH_MAX_PER_TICK`, your open PRs first, then
 * branches with no known PR (recently active ones first), least recently fed first in each group.
 * One slot stays for a branch with no known PR, so a PR opened with `gh pr create` is found.
 *
 * Latency bound, with the window hidden so no visible refresh competes: with N of your open PRs
 * on local worktrees, each is fed at least every ceil(N / (MAX - 1)) ticks. A tick queues at most
 * MAX = 6 refreshes, and the shared budget spaces starts 10 s apart, so a fed PR starts within
 * 60 s. For N <= 5 a state change therefore wakes the bot within one 2-minute tick plus 60 s,
 * about 2 minutes on average and 3 at worst. Six starts per 2 minutes is 15 per 5 minutes, which
 * leaves at least 5 of the 20-start budget for visible refreshes.
 */
export function planWatchedRefreshes(input: {
  worktrees: readonly BotPRWorktree[]
  viewer: string | null
  lastFedAt: ReadonlyMap<string, number>
  now: number
  max?: number
}): BotPRWorktree[] {
  const max = input.max ?? BOT_PR_WATCH_MAX_PER_TICK
  const groups: Record<WatchTier, BotPRWorktree[]> = { mine: [], recent: [], discovery: [] }
  for (const worktree of input.worktrees) {
    const tier = watchTier(worktree, input.viewer, input.now)
    if (tier !== null) {
      groups[tier].push(worktree)
    }
  }
  const fairOrder = (a: BotPRWorktree, b: BotPRWorktree): number =>
    (input.lastFedAt.get(a.id) ?? 0) - (input.lastFedAt.get(b.id) ?? 0) ||
    b.lastActivityAt - a.lastActivityAt ||
    a.id.localeCompare(b.id)
  const mine = groups.mine.toSorted(fairOrder)
  const unknown = [...groups.recent.toSorted(fairOrder), ...groups.discovery.toSorted(fairOrder)]
  const mineSlots = unknown.length > 0 ? Math.max(0, max - 1) : max
  const picked = mine.slice(0, mineSlots)
  return [...picked, ...unknown.slice(0, max - picked.length)]
}

/** The refresh candidate for a watched worktree, found by branch with the cached PR as fallback. */
export function watchedCandidate(
  worktree: BotPRWorktree,
  repo: BotPRRepo
): GitHubPRRefreshCandidate {
  const cached = worktree.cachedPR
  return {
    cacheKey: worktree.cacheKey,
    repoKind: 'git',
    repoId: repo.id,
    repoPath: repo.path,
    branch: worktree.branch,
    worktreeId: worktree.id,
    linkedPRNumber: worktree.linkedPRNumber,
    ...(worktree.linkedPRNumber === null && cached !== null
      ? { fallbackPRNumber: cached.number, fallbackPRSource: 'pr-cache' as const }
      : {})
  }
}

/**
 * Keeps the PRs bots watch refreshing while no window shows their worktree. Each tick queues a
 * bounded, rotating set of `watched` refreshes into the shared coordinator, whose background
 * budget paces them; the outcome observer turns what they find into PR events.
 */
export class BotPRWatchFeeder {
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly lastFedAt = new Map<string, number>()
  private ticking = false

  constructor(private readonly deps: BotPRWatchDeps) {}

  start(): void {
    if (this.timer !== null) {
      return
    }
    this.timer = setInterval(() => void this.tick(), BOT_PR_WATCH_INTERVAL_MS)
    this.timer.unref?.()
    void this.tick()
  }

  dispose(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Queues this tick's watched refreshes and returns how many it queued. */
  async tick(): Promise<number> {
    if (this.ticking || !this.deps.hasWatchingBot()) {
      return 0
    }
    this.ticking = true
    try {
      const now = (this.deps.now ?? Date.now)()
      const [worktrees, viewer] = await Promise.all([
        this.deps.worktrees(),
        this.deps.viewerLogin()
      ])
      const repos = new Map(this.deps.repos().map((repo) => [repo.id, repo]))
      const live = new Set(worktrees.map((worktree) => worktree.id))
      for (const id of this.lastFedAt.keys()) {
        if (!live.has(id)) {
          this.lastFedAt.delete(id)
        }
      }
      let queued = 0
      for (const worktree of planWatchedRefreshes({
        worktrees,
        viewer,
        lastFedAt: this.lastFedAt,
        now
      })) {
        const repo = repos.get(worktree.repoId)
        if (repo === undefined) {
          continue
        }
        this.deps.enqueue(watchedCandidate(worktree, repo), repo)
        this.lastFedAt.set(worktree.id, now)
        queued++
      }
      return queued
    } catch (error) {
      this.deps.warn?.('watched PR refresh could not be queued', {
        error: error instanceof Error ? error.message : String(error)
      })
      return 0
    } finally {
      this.ticking = false
    }
  }
}
