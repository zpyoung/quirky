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
import type { BotDefinition, BotItem } from '../../../shared/bots/bot-types'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../shared/github/pull-request-refresh-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { BotRuntime } from '../bot-runtime'
import {
  botOccurrenceDigest,
  deliverBotOccurrence,
  type BotOccurrenceRuntime
} from '../bot-delivery-occurrence'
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

export type BotPRChannelDeps = {
  runtime: Pick<BotRuntime, 'store' | 'deliver' | 'resetItemCounts'> & BotOccurrenceRuntime
  viewerLogin(): Promise<string | null>
  /** Subscribes to every PR refresh outcome; returns the unsubscribe. */
  observe?(
    listener: (candidate: GitHubPRRefreshCandidate, outcome: PRRefreshOutcome) => void
  ): () => void
  /** Told when a PR's head commit moved, so assignments bound to the old commit go stale. */
  onHead?: (prKey: string, headSha: string) => void
  now?: () => number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

/**
 * The Pull requests channel. Every PR refresh outcome is compared with the last state Quirky saw
 * of that PR; a change becomes one PR event, and each bot with the channel wakes once on its item
 * for that PR. Only PRs you authored count, and the same state at the same head never wakes twice.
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
    // saved before fan-out: a crash costs a missed wake, which the hourly run catches, never a double one
    store.savePRSnapshot(snapshot.prKey, settled)
    const headMoved =
      prev !== null && snapshot.headSha !== null && prev.headSha !== snapshot.headSha
    if (snapshot.headSha !== null && prev?.headSha !== snapshot.headSha) {
      this.deps.onHead?.(snapshot.prKey, snapshot.headSha)
    }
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
      if (!this.takeWake(bot.id)) {
        this.deps.warn?.('a bot is over its PR wake budget; the event is recorded only', {
          botId: bot.id,
          itemId: item.id
        })
        continue
      }
      await this.wake(bot, item, header, `${settled.headSha ?? 'no-head'}:${kinds.join(',')}`)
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

  /** A PR transition is one durable delivery, keyed by its item, full head, change kinds and what
   *  it says, so a replayed transition finds the wake it already made. */
  private async wake(
    bot: BotDefinition,
    item: BotItem,
    header: string,
    transition: string
  ): Promise<void> {
    await deliverBotOccurrence(this.deps.runtime, {
      occurrenceKey: `pr:${item.id}:${botOccurrenceDigest(`${transition}\n${header}`)}`,
      source: 'pull-request',
      trigger: {
        botId: bot.id,
        kind: 'pull-request',
        askedBy: 'pull-request',
        itemId: item.id,
        ...(item.chatId === null ? {} : { chatId: item.chatId }),
        title: item.title,
        text: header,
        rewake: false
      }
    })
  }
}
