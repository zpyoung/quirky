import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  botReviewSnapshotSchema,
  isSameBotReviewSource,
  isTerminalReview,
  observeBotReview,
  type BotReviewEvent,
  type BotReviewSource
} from '../../../shared/bots/bot-review'
import { BOT_OPEN_ITEM_STATUSES, type BotDefinition } from '../../../shared/bots/bot-types'
import type { Repo } from '../../../shared/repo-types'
import {
  AUTHORED_REVIEW_MAX_PAGES,
  type AuthoredReviewCursor,
  type AuthoredReview,
  type AuthoredReviewPage
} from '../../source-control/authored-review-observation'
import type { BotRuntime } from '../bot-runtime'
import { botReviewRepository, readAuthoredReviews } from './review-repositories'

const INTERVAL_MS = 120_000
const HOUR_MS = 3_600_000
const WAKES_PER_HOUR = 30
const snapshotRow = z.object({ snapshot: botReviewSnapshotSchema, itemId: z.string().nullable() })
const wakeTimes = z.array(z.number()).max(WAKES_PER_HOUR)
const EVENT_TEXT: Record<BotReviewEvent, string> = {
  opened: 'opened',
  reopened: 'reopened',
  closed: 'closed',
  merged: 'merged',
  'left-draft': 'marked ready for review',
  'became-draft': 'changed to draft',
  conflict: 'has a merge conflict',
  'changes-requested': 'has changes requested',
  'checks-red': 'checks failed',
  'checks-green': 'checks passed'
}

type ReviewCursor = { identity: string; page: number; next: AuthoredReviewCursor }
type ReviewGroup = { source: BotReviewSource; repo: Repo; bots: BotDefinition[] }

type ReviewChannelOptions = {
  runtime: Pick<BotRuntime, 'store' | 'isRunnable' | 'deliver' | 'closeItem'>
  repos: () => readonly Repo[]
  warn: (message: string) => void
  read?: typeof readAuthoredReviews
  now?: () => number
}

export class BotReviewChannel {
  private timer?: NodeJS.Timeout
  private readonly stopping = new AbortController()
  private readonly cursors = new Map<string, ReviewCursor>()
  private nextAt = 0
  private busy = false
  private lastRepoId = ''

  constructor(private readonly options: ReviewChannelOptions) {}

  start(): void {
    if (this.timer !== undefined || this.stopping.signal.aborted) {
      return
    }
    void this.tick()
    this.timer = setInterval(() => void this.tick(), INTERVAL_MS)
    this.timer.unref()
  }

  dispose(): void {
    clearInterval(this.timer)
    this.stopping.abort()
  }

  async tick(): Promise<void> {
    const at = (this.options.now ?? Date.now)()
    if (this.busy || at < this.nextAt || this.stopping.signal.aborted) {
      return
    }
    this.busy = true
    this.nextAt = at + INTERVAL_MS
    try {
      const { runtime } = this.options
      const watchers = runtime.store
        .listBots()
        .filter((bot) => bot.reviewSource != null && runtime.isRunnable(bot.id))
      if (watchers.length === 0) {
        return
      }
      const requestedRepos = new Set(watchers.map(({ reviewSource }) => reviewSource?.repoId))
      const groups = new Map<string, ReviewGroup>()
      for (const repo of this.options.repos()) {
        if (!requestedRepos.has(repo.id)) {
          continue
        }
        const source = botReviewRepository(repo)
        if (source !== null) {
          const bots = watchers.filter((bot) => isSameBotReviewSource(bot.reviewSource, source))
          if (bots.length > 0) {
            groups.set(repo.id, { source, repo, bots })
          }
        }
      }
      for (const id of this.cursors.keys()) {
        if (!groups.has(id)) {
          this.cursors.delete(id)
        }
      }
      const ids = [...groups.keys()].sort()
      const id = ids.find((key) => key > this.lastRepoId) ?? ids[0]
      const group = id === undefined ? undefined : groups.get(id)
      if (group !== undefined) {
        this.lastRepoId = group.repo.id
        await this.poll(group, at)
      }
    } catch {
      if (!this.stopping.signal.aborted) {
        this.options.warn('Could not poll hosted reviews.')
      }
    } finally {
      this.busy = false
    }
  }

  private async poll({ source, repo, bots }: ReviewGroup, at: number): Promise<void> {
    const cursor = this.cursors.get(repo.id)
    const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(30_000)])
    const page = await (this.options.read ?? readAuthoredReviews)(
      repo,
      cursor?.next ?? null,
      signal
    )
    signal.throwIfAborted()
    const registered = this.options
      .repos()
      .find(
        (current) =>
          current.id === repo.id && isSameBotReviewSource(botReviewRepository(current), source)
      )
    if (page === null || registered === undefined) {
      this.cursors.delete(repo.id)
      return
    }
    const identity = JSON.stringify([
      source.remoteRevision,
      page.provider,
      page.host,
      page.projectId,
      page.accountId
    ])
    if (cursor !== undefined && cursor.identity !== identity) {
      this.cursors.delete(repo.id)
      return
    }
    const pageNumber = (cursor?.page ?? 0) + 1
    if (page.next !== null && pageNumber < AUTHORED_REVIEW_MAX_PAGES) {
      this.cursors.set(repo.id, {
        identity,
        page: pageNumber,
        next: { provider: page.provider, value: page.next }
      })
    } else {
      this.cursors.delete(repo.id)
    }
    for (const bot of bots) {
      for (const review of page.reviews) {
        if (
          this.stopping.signal.aborted ||
          !this.options.runtime.isRunnable(bot.id) ||
          !isSameBotReviewSource(this.options.runtime.store.getBot(bot.id)?.reviewSource, source)
        ) {
          break
        }
        try {
          await this.ingest(bot.id, source, identity, page, review, at)
        } catch {
          this.options.warn('Could not record or deliver a hosted review event.')
        }
      }
    }
  }

  private async ingest(
    botId: string,
    source: BotReviewSource,
    identity: string,
    page: AuthoredReviewPage,
    review: AuthoredReview,
    at: number
  ): Promise<void> {
    const { runtime } = this.options
    const { store } = runtime
    const digest = createHash('sha256')
      .update(JSON.stringify([identity, review.number]))
      .digest('hex')
    const key = `review-snapshot:${botId}:${digest}`
    const saved = snapshotRow.safeParse(store.getSetting(key)).data
    const { snapshot, events } = observeBotReview(saved?.snapshot, review)
    const terminal = isTerminalReview(snapshot.state)
    if (saved === undefined && terminal) {
      return
    }
    const existing = saved?.itemId == null ? null : store.getItem(saved.itemId)
    const item =
      existing !== null && BOT_OPEN_ITEM_STATUSES.includes(existing.status) ? existing : null
    const title = page.provider === 'github' ? `PR #${review.number}` : `MR !${review.number}`
    const coordinate = `${page.host}/${page.project} ${title}`
    const text = events.map((event) => EVENT_TEXT[event]).join('; ')
    const header =
      events.length === 0
        ? undefined
        : `${coordinate}: ${text}${snapshot.head === null ? '' : ` (${snapshot.head.slice(0, 12)})`}.`
    const previous = saved?.snapshot
    if (
      previous !== undefined &&
      previous.state === snapshot.state &&
      previous.head === snapshot.head &&
      previous.checksSeen === snapshot.checksSeen &&
      previous.conflict === snapshot.conflict &&
      previous.changesRequested === snapshot.changesRequested
    ) {
      return
    }
    const recorded = store.recordReviewObservation({
      key,
      snapshot,
      item,
      ...(header === undefined ? {} : { activity: header }),
      ...(header !== undefined && !terminal && item === null
        ? { opened: { botId, title: coordinate, reviewSource: source } }
        : {})
    })
    if (recorded === null || header === undefined) {
      return
    }
    try {
      const wakeKey = `review-wakes:${botId}`
      const recent = (wakeTimes.safeParse(store.getSetting(wakeKey)).data ?? []).filter(
        (ts) => ts > at - HOUR_MS
      )
      if (recorded.cappedAt === null && recent.length < WAKES_PER_HOUR) {
        store.setSetting(wakeKey, [...recent, at])
        await runtime.deliver({
          botId,
          kind: 'review',
          askedBy: 'review',
          itemId: recorded.id,
          ...(recorded.chatId === null ? {} : { chatId: recorded.chatId }),
          title,
          text: header
        })
      }
    } finally {
      if (terminal) {
        await runtime.closeItem(recorded.id, 'done', header)
      }
    }
  }
}
