import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { prKeyFromUrl } from '../../../shared/bots/bot-pr-events'
import {
  botReviewSnapshotSchema,
  isSameBotReviewIdentity,
  isSameBotReviewSource,
  isTerminalReview,
  observeBotReview,
  type BotReviewEnrollment,
  type BotReviewEvent,
  type BotReviewSelection
} from '../../../shared/bots/bot-review'
import { BOT_OPEN_ITEM_STATUSES, type BotDefinition } from '../../../shared/bots/bot-types'
import type { Repo } from '../../../shared/repo-types'
import {
  AUTHORED_REVIEW_MAX_PAGES,
  type AuthoredReview,
  type AuthoredReviewPage
} from '../../source-control/authored-review-observation'
import type { BotRuntime } from '../bot-runtime'
import {
  claimedPRWakeTransition,
  recordPRWakeClaim,
  reviewWakeTransitionFromSnapshot
} from '../pr/bot-pr-channel'
import {
  currentBotReviewRepository,
  identifyBotReviewSource,
  readAuthoredReviews
} from './review-repositories'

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

type ReviewCursor = { enrollments: string; page: number; next: string }
type ReviewWatcher = { botId: string; source: BotReviewEnrollment }
type ReviewGroup = { repo: Repo; watchers: ReviewWatcher[] }
type BotPatch = Parameters<BotRuntime['update']>[1]

type ReviewChannelOptions = {
  runtime: Pick<BotRuntime, 'store' | 'isRunnable' | 'deliver' | 'closeItem' | 'update'>
  repos: () => readonly Repo[]
  warn: (message: string) => void
  identify?: typeof identifyBotReviewSource
  read?: typeof readAuthoredReviews
  now?: () => number
}

export class BotReviewChannel {
  private timer?: NodeJS.Timeout
  private readonly stopping = new AbortController()
  private readonly cursors = new Map<string, ReviewCursor>()
  private readonly enrolling = new Map<string, AbortController>()
  private nextAt = 0
  private busy = false
  private lastGroup = ''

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

  async updateSource(
    botId: string,
    selection: BotReviewSelection | null,
    patch: Omit<BotPatch, 'reviewSource'>
  ): Promise<{ bot: BotDefinition | null } | null> {
    const { runtime, repos } = this.options
    this.enrolling.get(botId)?.abort()
    this.enrolling.delete(botId)
    if (selection === null) {
      return { bot: await runtime.update(botId, { ...patch, reviewSource: null }) }
    }
    const repo = currentBotReviewRepository(repos(), selection)
    if (repo === undefined) {
      return null
    }
    const enrollment = new AbortController()
    this.enrolling.set(botId, enrollment)
    const signal = AbortSignal.any([
      enrollment.signal,
      this.stopping.signal,
      AbortSignal.timeout(30_000)
    ])
    try {
      const identity = await (this.options.identify ?? identifyBotReviewSource)(repo, signal).catch(
        () => null
      )
      if (
        identity === null ||
        signal.aborted ||
        currentBotReviewRepository(repos(), selection) === undefined
      ) {
        return null
      }
      const { repoId, remoteRevision } = selection
      return {
        bot: await runtime.update(botId, {
          ...patch,
          reviewSource: { repoId, remoteRevision, enrollment: { ...identity, id: randomUUID() } }
        })
      }
    } finally {
      if (this.enrolling.get(botId) === enrollment) {
        this.enrolling.delete(botId)
      }
    }
  }

  async tick(): Promise<void> {
    const at = (this.options.now ?? Date.now)()
    if (this.busy || at < this.nextAt || this.stopping.signal.aborted) {
      return
    }
    this.busy = true
    this.nextAt = at + INTERVAL_MS
    try {
      const { runtime, repos } = this.options
      const groups = new Map<string, ReviewGroup>()
      let catalog: readonly Repo[] | undefined
      for (const { id: botId, reviewSource } of runtime.store.listBots()) {
        if (reviewSource?.enrollment === undefined || !runtime.isRunnable(botId)) {
          continue
        }
        const { enrollment } = reviewSource
        const repo = currentBotReviewRepository((catalog ??= repos()), reviewSource)
        if (repo === undefined) {
          continue
        }
        const { provider, host, projectId, accountId } = enrollment
        const key = JSON.stringify([
          repo.id,
          reviewSource.remoteRevision,
          provider,
          host,
          projectId,
          accountId
        ])
        const watcher = { botId, source: { ...reviewSource, enrollment } }
        const group = groups.get(key)
        if (group === undefined) {
          groups.set(key, { repo, watchers: [watcher] })
        } else {
          group.watchers.push(watcher)
        }
      }
      for (const id of this.cursors.keys()) {
        if (!groups.has(id)) {
          this.cursors.delete(id)
        }
      }
      const ids = [...groups.keys()].sort()
      const key = ids.find((id) => id > this.lastGroup) ?? ids[0]
      const group = key === undefined ? undefined : groups.get(key)
      if (key !== undefined && group !== undefined) {
        this.lastGroup = key
        await this.poll(key, group, at)
      }
    } catch {
      if (!this.stopping.signal.aborted) {
        this.options.warn('Could not poll hosted reviews.')
      }
    } finally {
      this.busy = false
    }
  }

  private isCurrent({ botId, source }: ReviewWatcher): boolean {
    const { runtime, repos } = this.options
    const bot = runtime.store.getBot(botId)
    return (
      !this.stopping.signal.aborted &&
      bot?.deletedAt === null &&
      isSameBotReviewSource(bot.reviewSource, source) &&
      currentBotReviewRepository(repos(), source) !== undefined
    )
  }

  private async poll(key: string, { repo, watchers }: ReviewGroup, at: number): Promise<void> {
    const expected = watchers[0]?.source.enrollment
    if (expected === undefined) {
      return
    }
    const enrollments = watchers
      .map(({ source }) => source.enrollment.id)
      .sort()
      .join(',')
    const previous = this.cursors.get(key)
    const cursor = previous?.enrollments === enrollments ? previous : undefined
    this.cursors.delete(key)
    const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(30_000)])
    const page = await (this.options.read ?? readAuthoredReviews)(
      repo,
      expected,
      cursor?.next ?? null,
      signal
    )
    signal.throwIfAborted()
    if (page === null || !isSameBotReviewIdentity(expected, page)) {
      return
    }
    const pageNumber = (cursor?.page ?? 0) + 1
    if (
      page.next !== null &&
      pageNumber < AUTHORED_REVIEW_MAX_PAGES &&
      watchers.every((watcher) => this.isCurrent(watcher))
    ) {
      this.cursors.set(key, { enrollments, page: pageNumber, next: page.next })
    }
    for (const watcher of watchers) {
      for (const review of page.reviews) {
        if (!this.options.runtime.isRunnable(watcher.botId) || !this.isCurrent(watcher)) {
          break
        }
        try {
          await this.ingest(watcher, page, review, at)
        } catch {
          this.options.warn('Could not record or deliver a hosted review event.')
        }
      }
    }
  }

  private async ingest(
    watcher: ReviewWatcher,
    page: AuthoredReviewPage,
    review: AuthoredReview,
    at: number
  ): Promise<void> {
    const { botId, source } = watcher
    const { runtime } = this.options
    const { store } = runtime
    const digest = createHash('sha256')
      .update(JSON.stringify([source.enrollment.id, review.number]))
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
    const prKey =
      page.provider === 'github'
        ? prKeyFromUrl(`https://${page.host}/${page.project}/pull/${review.number}`)
        : null
    const transition = prKey === null ? null : reviewWakeTransitionFromSnapshot(snapshot)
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
      const alreadyWoken =
        prKey !== null &&
        transition !== null &&
        claimedPRWakeTransition(store, botId, prKey, 'review') === transition
      if (!alreadyWoken && recorded.cappedAt === null && recent.length < WAKES_PER_HOUR) {
        if (prKey !== null && transition !== null) {
          recordPRWakeClaim(store, botId, prKey, 'review', transition)
        }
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
      if (terminal && this.isCurrent(watcher)) {
        await runtime.closeItem(recorded.id, 'done', header)
      }
    }
  }
}
