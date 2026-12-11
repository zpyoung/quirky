import { BOT_PR_SWEEP_MIN_INTERVAL_MS } from '../../../shared/bots/bot-limits'
import {
  prKeyFromUrl,
  snapshotFromPR,
  type BotPRSnapshot
} from '../../../shared/bots/bot-pr-events'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { BotPRRepo, BotPRWorktree } from './bot-pr-worktrees'

const LAST_RUN_KEY = 'pr-sweep-last-run'

/** One open PR a repo listing returned; only its number, branch and url are read. */
export type BotSweptPR = { number: number; url: string; headRefName: string | null }

export class BotPRSweepRateLimited extends Error {}

export type BotPRSweepDeps = {
  repos(): readonly BotPRRepo[]
  /** Every worktree of the repo, on this computer or a remote host, so no PR gets a second one. */
  allWorktrees(): Promise<readonly Pick<BotPRWorktree, 'repoId' | 'branch' | 'linkedPRNumber'>[]>
  viewerLogin(): Promise<string | null>
  /** Your open PRs in one repo. Throws `BotPRSweepRateLimited` when GitHub's limit is hit. */
  listAuthoredOpenPRs(repo: BotPRRepo, viewer: string): Promise<BotSweptPR[]>
  /** A fresh read of one PR. Throws `BotPRSweepRateLimited` when GitHub's limit is hit. */
  readPR(repo: BotPRRepo, number: number): Promise<PRInfo | null>
  ingest(snapshot: BotPRSnapshot, pr: PRInfo): Promise<void>
  getSetting(key: string): unknown
  setSetting(key: string, value: unknown): void
  isGitHubRepo(repo: BotPRRepo): Promise<boolean>
  now?: () => number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

/**
 * The hourly sweep for your open PRs that have no worktree, which no refresh ever reads. It runs
 * before a Pull requests bot's schedule wake, at most once per 55 minutes across all bots, one
 * repo and one PR at a time, and stops at the first rate-limit error. GitHub only.
 */
export class BotPRSweep {
  private running: Promise<{ ran: boolean; found: number }> | null = null

  constructor(private readonly deps: BotPRSweepDeps) {}

  runIfDue(now = (this.deps.now ?? Date.now)()): Promise<{ ran: boolean; found: number }> {
    const last = this.deps.getSetting(LAST_RUN_KEY)
    if (typeof last === 'number' && now - last < BOT_PR_SWEEP_MIN_INTERVAL_MS) {
      return Promise.resolve({ ran: false, found: 0 })
    }
    this.running ??= this.run(now).finally(() => {
      this.running = null
    })
    return this.running
  }

  /** Records the run only once it read your PRs or hit a rate limit, so a failed start retries next hour. */
  private async run(now: number): Promise<{ ran: boolean; found: number }> {
    const viewer = await this.deps.viewerLogin()
    if (viewer === null) {
      return { ran: true, found: 0 }
    }
    const worktrees = await this.deps.allWorktrees()
    let found = 0
    try {
      for (const repo of this.deps.repos()) {
        if (!(await this.deps.isGitHubRepo(repo))) {
          continue
        }
        const local = worktrees.filter((worktree) => worktree.repoId === repo.id)
        for (const listed of await this.deps.listAuthoredOpenPRs(repo, viewer)) {
          const hasWorktree = local.some(
            (worktree) =>
              worktree.linkedPRNumber === listed.number ||
              (listed.headRefName !== null && worktree.branch === listed.headRefName)
          )
          if (hasWorktree || prKeyFromUrl(listed.url) === null) {
            continue
          }
          const pr = await this.deps.readPR(repo, listed.number)
          const snapshot = pr === null ? null : snapshotFromPR(pr, false)
          if (pr === null || snapshot === null || snapshot.prKey !== prKeyFromUrl(listed.url)) {
            continue
          }
          // a head branch read only now can still belong to a worktree the listing didn't name
          if (local.some((worktree) => worktree.branch === pr.headRefName)) {
            continue
          }
          await this.deps.ingest(snapshot, pr)
          found++
        }
      }
    } catch (error) {
      if (!(error instanceof BotPRSweepRateLimited)) {
        throw error
      }
      this.deps.warn?.('the PR sweep stopped at a GitHub rate limit; it resumes next hour')
    }
    this.deps.setSetting(LAST_RUN_KEY, now)
    return { ran: true, found }
  }
}
