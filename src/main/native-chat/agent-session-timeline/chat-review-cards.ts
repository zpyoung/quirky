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
const MAX_MERGED_PRODUCERS = 256
const GIT_OID = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u

type GitHubReview = Extract<ChatReviewLink, { provider: 'github' }>
type WatchContext = {
  directory: string
  /** Roster session whose rows a confirmed merge stamps: the session that owns the
   *  producing child's roster row, proven by that journal's own attribution. */
  sessionId: string
  /** Canonical id of the child agent whose tool call produced this evidence, when a child
   *  produced it. With `sessionId` it is the confirmed-merge join key: a verified merged
   *  review stamps only this producer in this session, never a same-id child of another
   *  conversation, a sibling sharing the branch or workspace, or a later reuse of the id. */
  producerId?: string
  /** Which invocation of `producerId` produced this evidence (journal attempt or provider
   *  handle link), when the producer proved one. Two proven invocations of one id in one
   *  session make a roster-side join ambiguous, and an ambiguous join never stamps. */
  producerInvocation?: string
  /** The roster session should republish: a merge was just confirmed for `producerId`. */
  onMerged?: () => void
  current: () => boolean
  publish: (key: string, notice: ChatReviewNotice) => Promise<void>
}

type CheckWatch = {
  review: GitHubReview
  head: string
  context: WatchContext
  deadline: number
  checksPublished: boolean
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

let sharedCards: ChatReviewCards | undefined
type ReviewMergedPublisher = {
  publish(sessionId: string): void
}
let reviewMergedPublisher: ReviewMergedPublisher | undefined

/** The one watch set a host runs: its turn observer and its background-task roster read the
 *  same confirmed merges, so both hold this instance. */
export function sharedChatReviewCards(): ChatReviewCards {
  sharedCards ??= new ChatReviewCards()
  return sharedCards
}

/** The roster republish a confirmed merge asks its host for, registered by the host that
 *  owns the roster; replaced, never stacked, when a host is rebuilt. */
export function registerHostReviewMergedPublisher(publisher: ReviewMergedPublisher): void {
  reviewMergedPublisher = publisher
}

export function publishHostReviewMerged(sessionId: string): void {
  reviewMergedPublisher?.publish(sessionId)
}

/** Checks are follow-up writes, never a reason to keep a turn or an idle journal alive. */
export class ChatReviewCards {
  private readonly watches = new Map<string, CheckWatch>()
  private timer: NodeJS.Timeout | undefined
  private polling = false
  /** Verified merges by proven invocation: roster session + producer id -> the invocation
   *  tags merged under it. Scoped per session, so a reused id in another conversation can
   *  never inherit a stamp, and per invocation, so two invocations of one id read as an
   *  ambiguous join. In-memory and bounded: a restart re-derives it by replaying journal
   *  evidence through `record`, which re-verifies each review before it stamps. */
  private readonly mergedProducers: Record<string, string[]> = {}

  hasMergedProducer(sessionId: string, producerId: string): boolean {
    const tags = this.mergedProducers[`${sessionId}\n${producerId}`]
    return tags !== undefined && tags.length === 1
  }

  private confirmMerged(context: WatchContext): void {
    if (context.producerId === undefined || !context.current()) {
      return
    }
    const key = `${context.sessionId}\n${context.producerId}`
    const tag = context.producerInvocation ?? ''
    const tags = this.mergedProducers[key] ?? []
    if (!tags.includes(tag)) {
      tags.push(tag)
    }
    delete this.mergedProducers[key]
    this.mergedProducers[key] = tags
    const keys = Object.keys(this.mergedProducers)
    for (const oldest of keys.slice(0, Math.max(0, keys.length - MAX_MERGED_PRODUCERS))) {
      delete this.mergedProducers[oldest]
    }
    context.onMerged?.()
  }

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
      if (pr?.headRefOid && pr.state.toLowerCase() === 'merged') {
        this.confirmMerged(context)
        continue
      }
      // Ignore a look-alike link the local gh installation could not verify.
      if (pr?.headRefOid && pr.state.toLowerCase() === 'open') {
        await this.watch(
          context,
          review,
          pr.headRefOid,
          pr.checksUnavailable ? undefined : summarizePRCheckRollup(pr.statusCheckRollup)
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
        !pr.headRepo ||
        !sameRemote(pr.headRepo, remote) ||
        pr.headRefName !== branch ||
        !pr.headSha?.startsWith(headPrefix)
      ) {
        continue
      }
      const review = chatReviewLink(pr.url)
      if (review?.provider === 'github') {
        if (pr.state.toLowerCase() === 'merged') {
          this.confirmMerged(context)
        } else if (pr.state === 'open' || pr.state === 'draft') {
          await this.watch(context, review, pr.headSha, pr.checksSummary)
        }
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
    const watchKey = `${context.sessionId}:${context.producerId ?? ''}:${context.producerInvocation ?? ''}:${key}`
    const verdict = summary ? checksVerdict(summary) : null
    if (verdict) {
      await context.publish(key, { kind: 'checks', review, head, verdict })
    }
    // A verdict ends the checks question, not the watch: the merged state is still
    // ahead, and this same poll is the only read that can confirm it.
    if (this.watches.size >= MAX_WATCHES || this.watches.has(watchKey)) {
      return
    }
    this.watches.set(watchKey, {
      context,
      review,
      head,
      deadline: Date.now() + WATCH_WINDOW_MS,
      checksPublished: verdict !== null
    })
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
        const pr = await readReview(context.directory, review).catch(() => null)
        if (pr && pr.headRefOid === head) {
          if (pr.state.toLowerCase() === 'merged') {
            if (this.watches.get(watchKey) === watch) {
              this.watches.delete(watchKey)
              this.confirmMerged(context)
            }
            continue
          }
          if (pr.state.toLowerCase() === 'closed') {
            this.watches.delete(watchKey)
            continue
          }
          if (!pr.checksUnavailable && Array.isArray(pr.statusCheckRollup)) {
            const verdict = checksVerdict(summarizePRCheckRollup(pr.statusCheckRollup))
            if (verdict && !watch.checksPublished && this.watches.get(watchKey) === watch) {
              watch.checksPublished = true
              await context.publish(`checks:${review.url}:${head}`, {
                kind: 'checks',
                review,
                head,
                verdict
              })
            }
            continue
          }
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
        if (verdict && !watch.checksPublished && this.watches.get(watchKey) === watch) {
          watch.checksPublished = true
          await context.publish(`checks:${review.url}:${head}`, {
            kind: 'checks',
            review,
            head,
            verdict
          })
        }
      } catch {
        // A provider error is not a verdict or a merge. Keep watching this head until the deadline.
      }
    }
  }
}
