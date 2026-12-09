import {
  getProviderChecksOutcome,
  summarizeProviderChecks
} from '../../../shared/provider-check-summary'
import { summarizePRCheckRollup } from '../../../shared/pr-check-status'
import type { ProviderCheckSummary } from '../../../shared/github/pull-request-types'
import {
  chatReviewLink,
  type ChatReviewLink,
  type ChatReviewNotice,
  type ChatReviewVerdict
} from '../../../shared/native-chat-review'
import { getPRForBranch } from '../../github/client'
import { getPRChecksViaRestFallback } from '../../github/client/check/get-pr-checks'
import { getPRByNumber } from '../../github/client/lookup/pr-number-lookup'
import { resolveGitHubRepoExecution } from '../../github/github-api-repository'
import { githubReadExecutionScope } from '../../github/github-read-execution-scope'
import type { ChatReviewEvidence } from './chat-review-evidence'

const POLL_INTERVAL_MS = 45_000
const WATCH_WINDOW_MS = 30 * 60_000
const MAX_WATCHES = 32
const GIT_OID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u

type GitHubReview = Extract<ChatReviewLink, { provider: 'github' }>
type WatchContext = {
  directory: string
  sessionId: string
  current: () => boolean
  publish: (key: string, notice: ChatReviewNotice) => Promise<void>
}

type CheckWatch = {
  review: GitHubReview
  head: string
  context: WatchContext
  deadline: number
}

async function readReview(directory: string, review: GitHubReview) {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(directory, review.slug)
  return ownerRepo
    ? getPRByNumber(
        ownerRepo,
        review.number,
        ghOptions,
        githubReadExecutionScope(ghOptions),
        null,
        {
          includeStackSummary: false
        }
      )
    : null
}

function checksVerdict(summary: ProviderCheckSummary): ChatReviewVerdict | null {
  if (summary.pending > 0) {
    return null
  }
  switch (getProviderChecksOutcome(summary)) {
    case 'success':
      return 'passed'
    case 'failure':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
    default:
      return null
  }
}

function sameRemote(
  left: { host?: string; owner: string; repo: string },
  right: { host: string; owner: string; repo: string }
): boolean {
  return (
    (left.host ?? 'github.com').toLowerCase() === right.host.toLowerCase() &&
    left.owner.toLowerCase() === right.owner.toLowerCase() &&
    left.repo.toLowerCase() === right.repo.toLowerCase()
  )
}

/** Checks are follow-up writes, never a reason to keep a turn or an idle journal alive. */
export class ChatReviewCards {
  private readonly watches = new Map<string, CheckWatch>()
  private timer: NodeJS.Timeout | undefined
  private polling = false

  async record(evidence: ChatReviewEvidence, context: WatchContext): Promise<void> {
    for (const review of evidence.opened) {
      if (!context.current()) {
        return
      }
      if (review.provider === 'gitlab') {
        await context.publish(`opened:${review.url}`, { kind: 'opened', review })
        continue
      }
      const pr = await readReview(context.directory, review).catch(() => null)
      await context.publish(`opened:${review.url}`, {
        kind: 'opened',
        review,
        ...(pr?.title ? { title: pr.title } : {})
      })
      // Ignore a look-alike link the local gh installation could not verify.
      if (pr?.headRefOid && pr.state.toLowerCase() === 'open') {
        await this.watch(
          context,
          review,
          pr.headRefOid,
          summarizePRCheckRollup(pr.statusCheckRollup)
        )
      }
    }
    for (const { remote, branch, headPrefix } of evidence.pushes) {
      if (!context.current()) {
        return
      }
      const pr = await getPRForBranch(context.directory, branch).catch(() => null)
      if (
        !pr ||
        (pr.state !== 'open' && pr.state !== 'draft') ||
        !pr.headRepo ||
        !sameRemote(pr.headRepo, remote) ||
        pr.headRefName !== branch ||
        !pr.headSha?.startsWith(headPrefix)
      ) {
        continue
      }
      const review = chatReviewLink(pr.url)
      if (review?.provider === 'github') {
        await this.watch(context, review, pr.headSha, pr.checksSummary)
      }
    }
  }

  private async watch(
    context: WatchContext,
    review: GitHubReview,
    head: string,
    summary?: ProviderCheckSummary
  ): Promise<void> {
    if (!context.current() || !GIT_OID.test(head)) {
      return
    }
    const key = `checks:${review.url}:${head}`
    const watchKey = `${context.sessionId}:${key}`
    const verdict = summary ? checksVerdict(summary) : null
    if (verdict) {
      this.watches.delete(watchKey)
      await context.publish(key, { kind: 'checks', review, head, verdict })
      return
    }
    if (this.watches.size >= MAX_WATCHES || this.watches.has(watchKey)) {
      return
    }
    this.watches.set(watchKey, { context, review, head, deadline: Date.now() + WATCH_WINDOW_MS })
    this.schedule()
  }

  private schedule(): void {
    if (this.timer || this.polling || this.watches.size === 0) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.polling = true
      void this.poll().finally(() => {
        this.polling = false
        this.schedule()
      })
    }, POLL_INTERVAL_MS)
    this.timer.unref()
  }

  private async poll(): Promise<void> {
    // New watches join the next tick, not the batch already reading the network.
    for (const [watchKey, watch] of Array.from(this.watches)) {
      if (this.watches.get(watchKey) !== watch) {
        continue
      }
      const { review, head, context, deadline } = watch
      if (!context.current() || Date.now() >= deadline) {
        this.watches.delete(watchKey)
        continue
      }
      try {
        const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
          context.directory,
          review.slug
        )
        if (!ownerRepo) {
          continue
        }
        // The generic checks API can fall back to the PR's current head. Read this SHA explicitly.
        const checks = await getPRChecksViaRestFallback(ownerRepo, head, ghOptions)
        const verdict = checks ? checksVerdict(summarizeProviderChecks(checks)) : null
        if (verdict && this.watches.get(watchKey) === watch) {
          this.watches.delete(watchKey)
          await context.publish(`checks:${review.url}:${head}`, {
            kind: 'checks',
            review,
            head,
            verdict
          })
        }
      } catch {
        // A provider error is not a check verdict. Keep watching this head until the deadline.
      }
    }
  }
}
