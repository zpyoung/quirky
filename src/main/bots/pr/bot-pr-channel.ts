import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  BOT_PR_SNAPSHOT_RETENTION_MS,
  BOT_PR_WAKES_PER_HOUR
} from '../../../shared/bots/bot-limits'
import {
  classifyPRChange,
  prEventHeader,
  prItemTitle,
  settledSnapshot,
  snapshotFromPR,
  type BotPRSnapshot
} from '../../../shared/bots/bot-pr-events'
import type { BotReviewSnapshot } from '../../../shared/bots/bot-review'
import type { BotDefinition, BotItem } from '../../../shared/bots/bot-types'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../shared/github/pull-request-refresh-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { BotRuntime } from '../bot-runtime'
import { isViewer } from './bot-pr-viewer'
import { isLocalGitRepo } from './bot-pr-worktrees'

const HOUR_MS = 60 * 60_000

const snapshotSchema: z.ZodType<BotPRSnapshot, unknown> = z.looseObject({
  prKey: z.string(),
  number: z.number(),
  repoSlug: z.string(),
  state: z.enum(['draft', 'open', 'closed', 'merged']),
  headSha: z.string().nullable(),
  checks: z.enum(['pending', 'success', 'failure', 'neutral']),
  failingCount: z.number(),
  conflict: z.boolean().nullable(),
  changesRequested: z.boolean(),
  authorLogin: z.string().nullable(),
  hasWorktree: z.boolean(),
  resolvedChecks: z.string().nullable().optional()
})

export type BotPRWakeChannel = 'pull-requests' | 'review'

type PRWakeClaimStore = {
  getSetting(key: string): unknown
  setSetting(key: string, value: unknown): void
}

const prWakeClaimSchema = z.object({
  pullRequests: z.string().nullable(),
  review: z.string().nullable()
})

function prWakeClaimKey(botId: string, prKey: string): string {
  const digest = createHash('sha256').update(prKey).digest('hex')
  return `pr-wake-claim:${botId}:${digest}`
}

function prResolvedChecksAtHead(snapshot: BotPRSnapshot): string {
  const resolved = snapshot.resolvedChecks ?? null
  if (resolved !== null) {
    const at = resolved.lastIndexOf(':')
    if (at !== -1 && resolved.slice(0, at) === (snapshot.headSha ?? '')) {
      return resolved.slice(at + 1) === 'failure' ? 'red' : 'green'
    }
    return ''
  }
  return snapshot.checks === 'failure' ? 'red' : snapshot.checks === 'success' ? 'green' : ''
}

/** The resulting PR state, described the same way by both wake channels so one transition wakes a bot once. */
export function prWakeTransitionFromSnapshot(snapshot: BotPRSnapshot): string {
  return JSON.stringify([
    snapshot.state,
    snapshot.headSha?.toLowerCase() ?? '',
    prResolvedChecksAtHead(snapshot),
    snapshot.conflict === null ? '' : String(snapshot.conflict),
    snapshot.changesRequested ? '1' : '0'
  ])
}

export function reviewWakeTransitionFromSnapshot(snapshot: BotReviewSnapshot): string {
  return JSON.stringify([
    snapshot.state,
    snapshot.head?.toLowerCase() ?? '',
    snapshot.checksSeen.at(-1) ?? '',
    snapshot.conflict === null ? '' : String(snapshot.conflict),
    snapshot.changesRequested === true ? '1' : '0'
  ])
}

/** The last transition the other wake channel delivered to this bot for this PR, or null. */
export function claimedPRWakeTransition(
  store: PRWakeClaimStore,
  botId: string,
  prKey: string,
  channel: BotPRWakeChannel
): string | null {
  const claim = prWakeClaimSchema.safeParse(store.getSetting(prWakeClaimKey(botId, prKey))).data
  return claim?.[channel === 'pull-requests' ? 'review' : 'pullRequests'] ?? null
}

/** Records that this channel woke the bot for this transition; call only when committing to wake. */
export function recordPRWakeClaim(
  store: PRWakeClaimStore,
  botId: string,
  prKey: string,
  channel: BotPRWakeChannel,
  transition: string
): void {
  const key = prWakeClaimKey(botId, prKey)
  const claim = prWakeClaimSchema.safeParse(store.getSetting(key)).data ?? {
    pullRequests: null,
    review: null
  }
  store.setSetting(key, {
    ...claim,
    [channel === 'pull-requests' ? 'pullRequests' : 'review']: transition
  })
}

export type BotPRChannelDeps = {
  runtime: Pick<BotRuntime, 'store' | 'deliver' | 'resetItemCounts'>
  viewerLogin(): Promise<string | null>
  /** Subscribes to every PR refresh outcome; returns the unsubscribe. */
  observe?(
    listener: (candidate: GitHubPRRefreshCandidate, outcome: PRRefreshOutcome) => void
  ): () => void
  now?: () => number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

/**
 * The Pull requests channel. Every PR refresh outcome is compared with the last state Quirky saw
 * of that PR; a change becomes one PR event, and each bot with the channel wakes once on its item
 * for that PR. Only PRs you authored count, and the same state at the same head never wakes twice.
 * A transition the hosted-review channel already woke this bot for is recorded only, never woken again.
 */
export class BotPRChannel {
  private stop: (() => void) | null = null
  private chain: Promise<unknown> = Promise.resolve()
  private readonly wakes = new Map<string, number[]>()

  constructor(private readonly deps: BotPRChannelDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  start(): void {
    if (this.stop !== null || this.deps.observe === undefined) {
      return
    }
    this.stop = this.deps.observe((candidate, outcome) => {
      const repo = {
        id: candidate.repoId,
        kind: candidate.repoKind,
        connectionId: candidate.connectionId,
        executionHostId: candidate.executionHostId
      }
      if (outcome.kind !== 'found' || !isLocalGitRepo(repo)) {
        return
      }
      const snapshot = snapshotFromPR(outcome.pr, candidate.worktreeId !== undefined)
      if (snapshot !== null) {
        void this.ingest(snapshot, outcome.pr)
      }
    })
  }

  dispose(): void {
    this.stop?.()
    this.stop = null
  }

  /** Classifies one read of a PR and wakes the bots that watch it. Runs one read at a time. */
  ingest(snapshot: BotPRSnapshot, pr: PRInfo): Promise<void> {
    const next = this.chain.then(() => this.ingestNow(snapshot, pr))
    this.chain = next.catch((error: unknown) =>
      this.deps.warn?.('a PR event could not be delivered', {
        prKey: snapshot.prKey,
        error: error instanceof Error ? error.message : String(error)
      })
    )
    return next
  }

  /** Forgets closed and merged PRs nobody has refreshed for a week. */
  prune(): void {
    this.deps.runtime.store.prunePRSnapshots(this.now() - BOT_PR_SNAPSHOT_RETENTION_MS)
  }

  private async ingestNow(snapshot: BotPRSnapshot, pr: PRInfo): Promise<void> {
    if (!isViewer(snapshot.authorLogin, await this.deps.viewerLogin())) {
      return
    }
    const { store } = this.deps.runtime
    const stored = snapshotSchema.safeParse(store.getPRSnapshot(snapshot.prKey))
    const prev = stored.success ? stored.data : null
    const kinds = classifyPRChange(prev, snapshot)
    const settled = settledSnapshot(prev, snapshot)
    const transition = prWakeTransitionFromSnapshot(settled)
    // saved before fan-out: a crash costs a missed wake, which the hourly run catches, never a double one
    store.savePRSnapshot(snapshot.prKey, settled)
    const headMoved =
      prev !== null && snapshot.headSha !== null && prev.headSha !== snapshot.headSha
    for (const bot of store.listBots()) {
      if (bot.deletedAt !== null || !bot.channels.includes('pull-requests')) {
        continue
      }
      let item = store.findOpenItemByPRKey(bot.id, snapshot.prKey)
      if (item !== null && headMoved && item.cappedAt === null) {
        await this.deps.runtime.resetItemCounts(item.id, snapshot.headSha ?? '')
      }
      if (kinds.length === 0) {
        continue
      }
      if (item === null) {
        if (kinds.every((kind) => kind === 'closed' || kind === 'merged')) {
          continue
        }
        item = store.openItem({
          botId: bot.id,
          title: prItemTitle(snapshot.number, pr.title),
          askedBy: 'pull-request',
          status: 'planned',
          chatId: null,
          prKey: snapshot.prKey
        })
      }
      const header = prEventHeader(settled, kinds, item.id)
      store.addActivity(item.id, 'pr-event', header.split('\n')[0])
      if (claimedPRWakeTransition(store, bot.id, snapshot.prKey, 'pull-requests') === transition) {
        continue
      }
      if (!this.takeWake(bot.id)) {
        this.deps.warn?.('a bot is over its PR wake budget; the event is recorded only', {
          botId: bot.id,
          itemId: item.id
        })
        continue
      }
      recordPRWakeClaim(store, bot.id, snapshot.prKey, 'pull-requests', transition)
      await this.wake(bot, item, header)
    }
  }

  private takeWake(botId: string): boolean {
    const now = this.now()
    const recent = (this.wakes.get(botId) ?? []).filter((at) => now - at < HOUR_MS)
    if (recent.length >= BOT_PR_WAKES_PER_HOUR) {
      this.wakes.set(botId, recent)
      return false
    }
    recent.push(now)
    this.wakes.set(botId, recent)
    return true
  }

  private async wake(bot: BotDefinition, item: BotItem, header: string): Promise<void> {
    await this.deps.runtime.deliver({
      botId: bot.id,
      kind: 'pull-request',
      askedBy: 'pull-request',
      itemId: item.id,
      ...(item.chatId === null ? {} : { chatId: item.chatId }),
      title: item.title,
      text: header,
      rewake: false
    })
  }
}
