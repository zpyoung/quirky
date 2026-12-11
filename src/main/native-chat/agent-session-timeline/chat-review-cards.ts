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
import {
  CHAT_REVIEW_HEAD,
  type ChatReviewWatchOrigin,
  type ChatReviewWatchStore,
  type PendingChatReviewWatch
} from '../agent-session-journal/chat-review-watch-store'

const POLL_INTERVAL_MS = 45_000
const WATCH_WINDOW_MS = 30 * 60_000
const MAX_WATCHES = 32

type GitHubReview = Extract<ChatReviewLink, { provider: 'github' }>
export type ChatReviewWatchContext = {
  directory: string
  current: () => boolean
  publish: (key: string, notice: ChatReviewNotice) => Promise<void>
}

type WatchContext = ChatReviewWatchContext & ChatReviewWatchOrigin

type CheckWatch = {
  pending: PendingChatReviewWatch
  context?: ChatReviewWatchContext
}

export function chatReviewCheckKey({
  review,
  head
}: Pick<PendingChatReviewWatch, 'review' | 'head'>): string {
  return `checks:${review.url}:${head}`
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
  private stopped = false

  constructor(
    private readonly durable?: {
      store: ChatReviewWatchStore
      resolve: (watch: PendingChatReviewWatch) => Promise<ChatReviewWatchContext | null>
    }
  ) {}

  restore(): void {
    if (this.durable) {
      for (const pending of this.durable.store.load(Date.now())) {
        this.watches.set(`${pending.sessionId}:${pending.epoch}:${chatReviewCheckKey(pending)}`, {
          pending
        })
      }
      this.schedule()
    }
  }

  dispose(): void {
    this.stopped = true
    clearTimeout(this.timer)
    this.timer = undefined
    this.watches.clear()
  }

  async record(evidence: ChatReviewEvidence, context: WatchContext): Promise<void> {
    if (this.stopped) {
      return
    }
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
    if (this.stopped || !context.current() || !CHAT_REVIEW_HEAD.test(head)) {
      return
    }
    const { sessionId, epoch, toolItemId, turnScope } = context
    const pending = {
      sessionId,
      epoch,
      toolItemId,
      turnScope,
      review,
      head,
      deadline: Date.now() + WATCH_WINDOW_MS
    }
    const key = chatReviewCheckKey(pending)
    const watchKey = `${sessionId}:${epoch}:${key}`
    if (this.watches.has(watchKey)) {
      return
    }
    const verdict = summary ? checksVerdict(summary) : null
    if (verdict) {
      await context.publish(key, { kind: 'checks', review, head, verdict })
      return
    }
    if (this.watches.size >= MAX_WATCHES) {
      return
    }
    if (this.durable && !this.durable.store.save(pending)) {
      return
    }
    this.watches.set(watchKey, { pending, ...(!this.durable ? { context } : {}) })
  }

  private finish(watchKey: string, watch: CheckWatch): void {
    if (this.watches.get(watchKey) === watch) {
      this.durable?.store.remove(watch.pending)
      this.watches.delete(watchKey)
    }
  }

  private schedule(): void {
    if (this.stopped || this.timer || this.polling || this.watches.size === 0) {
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
      const { review, head, deadline } = watch.pending
      try {
        if (Date.now() >= deadline) {
          this.finish(watchKey, watch)
          continue
        }
        const context = this.durable ? await this.durable.resolve(watch.pending) : watch.context
        if (this.watches.get(watchKey) !== watch) {
          continue
        }
        if (!context?.current()) {
          this.finish(watchKey, watch)
          continue
        }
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
          await context.publish(chatReviewCheckKey(watch.pending), {
            kind: 'checks',
            review,
            head,
            verdict
          })
          this.finish(watchKey, watch)
        }
      } catch {
        // A provider error is not a check verdict. Keep watching this head until the deadline.
      }
    }
  }
}
