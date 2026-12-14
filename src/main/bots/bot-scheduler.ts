import { createHash } from 'node:crypto'
import { nextAutomationOccurrenceAfter } from '../../shared/automation-schedule-occurrences'
import {
  BOT_CHECK_BACK_MS,
  BOT_SEED_JOURNAL_LINES,
  BOT_TIDY_UP_HOUR
} from '../../shared/bots/bot-limits'
import { timerTrigger } from '../../shared/bots/bot-seed'
import { checkTidyUp, tidyUpPrompt } from '../../shared/bots/bot-tidy-up'
import type { BotDefinition, BotItem, BotWait } from '../../shared/bots/bot-types'
import type { BotRuntime, BotTrigger } from './bot-runtime'

export const BOT_SCHEDULER_TICK_MS = 60_000
/** Timer chats one tick may start, so a long sleep's backlog wakes bots a few at a time. */
export const BOT_CATCH_UP_PER_TICK = 5
const TIDY_UP_RUN_MS = 10 * 60_000
/** Nightly tidy-ups one tick may start, so a long sleep doesn't start every bot's at once. */
const TIDY_UPS_PER_TICK = 2
const TIDY_KEY_PREFIX = 'tidy:'
const HOUR_MS = 60 * 60_000

type TidyState = { lastSlot: number; lastResult: string; at: number; inputHash?: string }

function isTidyState(value: unknown): value is TidyState {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'lastSlot') === 'number' &&
    typeof Reflect.get(value, 'lastResult') === 'string'
  )
}

/** The most recent 03:00 local time at or before `now`. */
export function tidyUpSlot(now: number): number {
  const slot = new Date(now)
  slot.setHours(BOT_TIDY_UP_HOUR, 0, 0, 0)
  if (slot.getTime() > now) {
    slot.setDate(slot.getDate() - 1)
  }
  return slot.getTime()
}

/** Each bot's fixed offset within the tidy-up hour, so bots don't all start at once. */
export function tidyUpOffset(botId: string): number {
  return createHash('sha256').update(botId).digest().readUInt32BE(0) % HOUR_MS
}

export type BotSchedulerDeps = {
  runtime: BotRuntime
  /** The sweep for your worktree-less PRs, run before a Pull requests bot's schedule wake. */
  prSweep?: { runIfDue(): Promise<unknown> }
  now?: () => number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

/**
 * Fires bot timers. A due wait or reminder fires exactly once, however late: after a sleep, missed
 * timers fire once on wake, a few per tick, and a wake that fails to deliver goes back on the bot's
 * queue. A paused bot's timers and queue wait for it. A waiting item with nothing set to wake it
 * gets one check-back after 3 days. A schedule runs only once you confirmed it, and a run missed
 * during sleep fires once. Each bot's memory is tidied nightly.
 */
export class BotScheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false
  private readonly tidying = new Set<string>()

  constructor(private readonly deps: BotSchedulerDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private warn(message: string, fields?: Record<string, unknown>): void {
    ;(this.deps.warn ?? ((text, extra) => console.warn(`[bots] ${text}`, extra ?? {})))(
      message,
      fields
    )
  }

  start(): void {
    if (this.timer !== null) {
      return
    }
    this.timer = setInterval(() => void this.tick(), BOT_SCHEDULER_TICK_MS)
    this.timer.unref()
    void this.tick()
  }

  dispose(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** One pass; a pass still running makes the next one skip. */
  async tick(): Promise<void> {
    if (this.ticking) {
      return
    }
    this.ticking = true
    try {
      let budget = BOT_CATCH_UP_PER_TICK
      budget = await this.fireWaits(budget)
      budget = await this.checkBack(budget)
      budget = await this.runSchedules(budget)
      await this.flushQueues(budget)
      await this.deps.runtime.expireIdleChats()
      this.tidyUps()
      void this.deps.runtime
        .retryChannelSessionPurges()
        .catch((error: unknown) =>
          this.warn('channel history cleanup failed', { error: String(error) })
        )
    } catch (error) {
      this.warn('a scheduler pass failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    } finally {
      this.ticking = false
    }
  }

  /** Delivers a timer's trigger; a failed launch puts it back on the bot's queue for a later tick. */
  private async wake(trigger: BotTrigger): Promise<void> {
    try {
      await this.deps.runtime.deliver(trigger)
    } catch (error) {
      this.warn('a bot wake could not be delivered; it will retry', {
        botId: trigger.botId,
        error: error instanceof Error ? error.message : String(error)
      })
      this.deps.runtime.requeue(trigger)
    }
  }

  private async fireWaits(budget: number): Promise<number> {
    const { runtime } = this.deps
    let left = budget
    for (const wait of runtime.store.listDueWaits(this.now())) {
      if (left <= 0) {
        break
      }
      if (!runtime.isRunnable(wait.botId)) {
        continue
      }
      const item = wait.itemId === null ? null : runtime.store.getItem(wait.itemId)
      if (wait.kind === 'wait' && wait.expiryOnly) {
        if (runtime.store.settleWait(wait.id, 'expired') !== null && item !== null) {
          await this.expire(item, wait)
        }
        continue
      }
      if (runtime.store.settleWait(wait.id, 'fired') === null) {
        continue
      }
      left -= 1
      await this.wake({
        botId: wait.botId,
        kind: 'timer',
        askedBy: 'timer',
        title: item === null ? wait.note : item.title,
        rewake: item !== null,
        ...(item === null ? {} : { itemId: item.id }),
        ...(wait.chatId === null ? {} : { chatId: wait.chatId }),
        text: timerTrigger({
          kind: wait.kind === 'reminder' ? 'reminder' : 'wait',
          note: wait.note,
          itemId: wait.itemId,
          at: wait.dueAt
        })
      })
    }
    return left
  }

  /** A wait that ran to its 7-day expiry moves the item to Needs you, and you decide what's next. */
  private async expire(item: BotItem, wait: BotWait): Promise<void> {
    const { runtime } = this.deps
    if (item.status !== 'waiting') {
      return
    }
    const bot = runtime.store.getBot(item.botId)
    if (bot === null) {
      return
    }
    const question = `Wait expired after 7 days: ${wait.note}`
    const expired: BotItem = { ...item, status: 'needs-you', question, updatedAt: this.now() }
    runtime.store.saveItem(expired)
    runtime.store.addActivity(item.id, 'status', question)
    await runtime.raise(
      bot,
      expired,
      `${bot.name} · Item ${item.number}: ${question}. What should it do?`,
      'expired'
    )
  }

  private async checkBack(budget: number): Promise<number> {
    const { runtime } = this.deps
    let left = budget
    const now = this.now()
    for (const item of runtime.store.listWaitingItems()) {
      if (left <= 0) {
        break
      }
      const since = item.waitingSince ?? item.updatedAt
      if (
        (item.checkedBackAt ?? null) !== null ||
        item.cappedAt !== null ||
        since + BOT_CHECK_BACK_MS > now ||
        !runtime.isRunnable(item.botId) ||
        runtime.store
          .listItemWaits(item.id)
          .some((wait) => wait.state === 'pending' && !wait.expiryOnly)
      ) {
        continue
      }
      runtime.store.saveItem({ ...item, checkedBackAt: now, updatedAt: now })
      runtime.store.addActivity(
        item.id,
        'note',
        'Waited 3 days with nothing set to wake it; checked back once'
      )
      left -= 1
      await this.wake({
        botId: item.botId,
        kind: 'timer',
        askedBy: 'timer',
        title: item.title,
        itemId: item.id,
        ...(item.chatId === null ? {} : { chatId: item.chatId }),
        rewake: true,
        text: timerTrigger({
          kind: 'check-back',
          note: item.waitingOn ?? 'something to happen',
          itemId: item.id,
          at: now
        })
      })
    }
    return left
  }

  private async runSchedules(budget: number): Promise<number> {
    const { runtime } = this.deps
    let left = budget
    const now = this.now()
    for (const bot of runtime.store.listBots()) {
      const schedule = bot.schedule
      if (schedule === null || schedule.confirmedAt === null || !runtime.isRunnable(bot.id)) {
        continue
      }
      if (schedule.nextRunAt === null) {
        this.saveNextRun(bot.id, now)
        continue
      }
      if (schedule.nextRunAt > now || left <= 0) {
        continue
      }
      // one run however many were missed, then the next occurrence after now
      this.saveNextRun(bot.id, now)
      left -= 1
      if (bot.channels.includes('pull-requests')) {
        await this.deps.prSweep
          ?.runIfDue()
          .catch((error: unknown) =>
            this.warn('the PR sweep failed; the schedule still runs', { error: String(error) })
          )
      }
      await this.wake({
        botId: bot.id,
        kind: 'timer',
        askedBy: 'timer',
        title: schedule.summary,
        text: timerTrigger({ kind: 'schedule', note: schedule.summary, itemId: null, at: now })
      })
    }
    return left
  }

  /** Writes only the schedule's next run onto the bot as it is now, so a pause or edit isn't undone. */
  private saveNextRun(botId: string, now: number): void {
    const bot = this.deps.runtime.store.getBot(botId)
    if (bot === null || bot.schedule === null || bot.schedule.confirmedAt === null) {
      return
    }
    let nextRunAt: number | null
    try {
      nextRunAt = nextAutomationOccurrenceAfter(bot.schedule.rrule, bot.schedule.confirmedAt, now)
    } catch {
      nextRunAt = null
    }
    this.deps.runtime.store.saveBot({ ...bot, schedule: { ...bot.schedule, nextRunAt } })
  }

  private async flushQueues(budget: number): Promise<void> {
    let left = budget
    for (const bot of this.deps.runtime.store.listBots()) {
      if (left <= 0) {
        return
      }
      left -= await this.deps.runtime.flushSome(bot.id, left)
    }
  }

  // tidy-up

  /**
   * Starts each bot's tidy-up once a night, from 03:00 plus its own offset, a few per tick; a
   * missed night runs on wake.
   */
  private tidyUps(): void {
    const now = this.now()
    const slot = tidyUpSlot(now)
    let left = TIDY_UPS_PER_TICK - this.tidying.size
    for (const bot of this.deps.runtime.store.listBots()) {
      if (left <= 0) {
        return
      }
      if (this.tidying.has(bot.id) || !this.deps.runtime.isRunnable(bot.id)) {
        continue
      }
      const state = this.tidyState(bot.id)
      if ((state?.lastSlot ?? 0) >= slot || now < slot + tidyUpOffset(bot.id)) {
        continue
      }
      left -= 1
      void this.tidyUp(bot, slot)
    }
  }

  tidyState(botId: string): TidyState | null {
    const state = this.deps.runtime.store.getSetting(`${TIDY_KEY_PREFIX}${botId}`)
    return isTidyState(state) ? state : null
  }

  /**
   * Runs one tool-free tidy-up and writes it only if code accepts the reply and MEMORY.md is
   * still what it read: topic and archive lines, then MEMORY.md, in one step, with a history row
   * for Undo. A rejected or failed run writes nothing and records why. One run per bot at a time,
   * and a bot whose memory and journal haven't changed since its last tidy-up is skipped.
   */
  async tidyUp(bot: BotDefinition, slot: number): Promise<string> {
    if (this.tidying.has(bot.id)) {
      return 'running'
    }
    const { runtime } = this.deps
    this.tidying.add(bot.id)
    const previous = this.tidyState(bot.id)
    const record = (lastResult: string, inputHash?: string): string => {
      runtime.store.setSetting(`${TIDY_KEY_PREFIX}${bot.id}`, {
        lastSlot: slot,
        lastResult,
        at: this.now(),
        ...(inputHash === undefined ? {} : { inputHash })
      })
      return lastResult
    }
    try {
      const blocked = runtime.toolFreeBlocked(bot.id)
      if (blocked !== null) {
        return record(blocked)
      }
      const files = await runtime.filesFor(bot)
      const before = await files.readMemory()
      const journal = await files.recentJournal(BOT_SEED_JOURNAL_LINES)
      const inputHash = createHash('sha256')
        .update(before)
        .update('\0')
        .update(journal.join('\n'))
        .digest('hex')
      if (previous?.inputHash === inputHash) {
        return record('unchanged', inputHash)
      }
      const reply = await runtime.runToolFree(
        bot,
        tidyUpPrompt({ name: bot.name, memory: before, journal, now: this.now() }),
        TIDY_UP_RUN_MS
      )
      if (reply === null) {
        return record('no-reply')
      }
      const checked = checkTidyUp(before, reply, this.now())
      if (!checked.ok) {
        return record(checked.failure)
      }
      const { plan } = checked
      if (plan.memory === before) {
        return record('no-change', inputHash)
      }
      const change = await files.applyTidyUp(before, plan)
      if (change === null) {
        return record('changed')
      }
      const summary = `Tidied memory: ${plan.added} added, ${plan.removed} removed, ${plan.filed} filed`
      runtime.store.addMemoryHistory({
        botId: bot.id,
        kind: 'tidy-up',
        before: change.before,
        after: change.after,
        filed: change.filed,
        summary
      })
      runtime.logUpdate(bot.id, { event: 'tidy-up', summary })
      return record(
        'applied',
        createHash('sha256')
          .update(change.after)
          .update('\0')
          .update(journal.join('\n'))
          .digest('hex')
      )
    } catch (error) {
      this.warn('a tidy-up failed', {
        botId: bot.id,
        error: error instanceof Error ? error.message : String(error)
      })
      return record('failed')
    } finally {
      this.tidying.delete(bot.id)
    }
  }
}
