import { createHash } from 'node:crypto'
import {
  isNextRunOutsideZoneSchedule,
  nextAutomationOccurrenceAfter
} from '../../shared/automation-schedule-occurrences'
import {
  BOT_CHECK_BACK_MS,
  BOT_SEED_JOURNAL_LINES,
  BOT_TIDY_UP_HOUR
} from '../../shared/bots/bot-limits'
import { timerTrigger } from '../../shared/bots/bot-seed'
import { checkTidyUp, tidyUpPrompt } from '../../shared/bots/bot-tidy-up'
import type { BotDefinition, BotItem, BotWait } from '../../shared/bots/bot-types'
import type { BotDeliverySource } from '../../shared/bots/bot-delivery-types'
import { settleWithin, type BotDeliveryDrain } from './bot-delivery-drain'
import type { BotRuntime, BotTrigger } from './bot-runtime'

export const BOT_SCHEDULER_TICK_MS = 60_000
/** Timer chats one tick may start, so a long sleep's backlog wakes bots a few at a time. */
export const BOT_CATCH_UP_PER_TICK = 5
const TIDY_UP_RUN_MS = 10 * 60_000
/** Nightly tidy-ups one tick may start, so a long sleep doesn't start every bot's at once. */
const TIDY_UPS_PER_TICK = 2
const TIDY_KEY_PREFIX = 'tidy:'
const HOUR_MS = 60 * 60_000
/** The longest one step may hold a pass, so a stalled step never stops the next one; it outlasts
 *  one delivery attempt's own bound. */
const UPKEEP_STEP_MS = 120_000
const PR_SWEEP_MS = 60_000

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
  /** Assignment upkeep: owed wakes, deadlines, worker stops and items a crash left open. */
  assignments?: { reconcile(): Promise<void> }
  now?: () => number
  warn?: (message: string, fields?: Record<string, unknown>) => void
}

/**
 * Quirky's one scheduler for bots. A due wait, reminder, check-back or schedule run becomes one
 * durable delivery in the same write that settles its source, however late: after a sleep or a
 * restart each fires once, and a schedule's missed runs coalesce into one. Deliveries go out a few
 * per tick, fairly across bots, and one that fails waits its own backoff without holding the rest.
 * A paused bot's timers and deliveries wait for it. Upkeep runs every pass whatever delivery did.
 */
export class BotScheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private ticking = false
  private kicked = false
  private readonly tidying = new Set<string>()

  constructor(private readonly deps: BotSchedulerDeps) {}

  private get drain(): BotDeliveryDrain {
    return this.deps.runtime.drain
  }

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
    this.deps.runtime.onDeliveryQueued(() => this.kick())
    void this.tick()
  }

  /** Runs a pass soon for new interactive work; one pass at a time, and none is lost. */
  kick(): void {
    if (this.timer === null) {
      return
    }
    if (this.ticking) {
      this.kicked = true
      return
    }
    void this.tick()
  }

  dispose(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /**
   * One pass: take in what fell due, settle interrupted deliveries, send a few, then upkeep. Each
   * step has its own error handling and bound, so one failing or stalling never stops the others.
   */
  async tick(): Promise<void> {
    if (this.ticking) {
      return
    }
    this.ticking = true
    try {
      await this.step('wait intake', () => this.fireWaits())
      await this.step('check-back intake', () => this.checkBack())
      await this.step('schedule intake', () => this.runSchedules())
      await this.step('assignments', async () => this.deps.assignments?.reconcile())
      await this.step('delivery recovery', () => this.drain.recover())
      await this.step('delivery', () => this.drain.run(BOT_CATCH_UP_PER_TICK))
      await this.step('idle chats', () => this.deps.runtime.expireIdleChats())
      await this.step('tidy-ups', async () => this.tidyUps())
      void this.deps.runtime
        .retryChannelSessionPurges()
        .catch((error: unknown) =>
          this.warn('channel history cleanup failed', { error: String(error) })
        )
    } finally {
      this.ticking = false
    }
    if (this.kicked) {
      this.kicked = false
      void this.tick()
    }
  }

  private async step(name: string, body: () => Promise<unknown>): Promise<void> {
    const work = Promise.resolve()
      .then(body)
      .catch((error: unknown) =>
        this.warn(`a scheduler ${name} step failed`, {
          error: error instanceof Error ? error.message : String(error)
        })
      )
    if ((await settleWithin(work, UPKEEP_STEP_MS)) === 'timeout') {
      this.warn(`a scheduler ${name} step is slow; the pass went on`)
    }
  }

  /** Takes in one timer occurrence together with the change that settles its source. */
  private intake(
    occurrenceKey: string,
    source: BotDeliverySource,
    trigger: BotTrigger,
    commitSource: () => boolean
  ): boolean {
    const result = this.deps.runtime.deliveries.intake(
      { botId: trigger.botId, occurrenceKey, source, trigger },
      commitSource
    )
    if (result === 'full') {
      this.warn('a bot has too many deliveries waiting; this wake waits for room', {
        botId: trigger.botId
      })
    }
    return result === 'admitted'
  }

  private async fireWaits(): Promise<void> {
    const { runtime } = this.deps
    for (const wait of runtime.store.listDueWaits(this.now())) {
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
      this.intake(
        `wait:${wait.id}`,
        wait.kind === 'reminder' ? 'reminder' : 'wait',
        {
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
        },
        () => runtime.store.settleWait(wait.id, 'fired') !== null
      )
    }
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

  private async checkBack(): Promise<void> {
    const { runtime } = this.deps
    const now = this.now()
    for (const item of runtime.store.listWaitingItems()) {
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
      this.intake(
        `check-back:${item.id}:${since}`,
        'check-back',
        {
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
        },
        () => {
          const current = runtime.store.getItem(item.id)
          if (current === null || (current.checkedBackAt ?? null) !== null) {
            return false
          }
          runtime.store.saveItem({ ...current, checkedBackAt: now, updatedAt: now })
          runtime.store.addActivity(
            item.id,
            'note',
            'Waited 3 days with nothing set to wake it; checked back once'
          )
          return true
        }
      )
    }
  }

  private async runSchedules(): Promise<void> {
    const { runtime } = this.deps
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
      // earlier builds computed the next run on the host's clock
      if (
        isNextRunOutsideZoneSchedule(
          { ...schedule, dtstart: schedule.confirmedAt },
          schedule.nextRunAt
        )
      ) {
        const after = Math.min(now, schedule.nextRunAt)
        this.saveNextRun(bot.id, after, schedule.confirmedAt, schedule.nextRunAt)
        continue
      }
      if (schedule.nextRunAt > now) {
        continue
      }
      const due = schedule.nextRunAt
      const confirmedAt = schedule.confirmedAt
      const advance = () => this.saveNextRun(bot.id, now, confirmedAt, due)
      // missed runs coalesce: while one run waits to go out, later ones only move the schedule on
      if (runtime.deliveries.hasWaitingSchedule(bot.id)) {
        runtime.store.database.write(advance)
        continue
      }
      const admitted = this.intake(
        `schedule:${bot.id}:${confirmedAt}:${due}`,
        'schedule',
        {
          botId: bot.id,
          kind: 'timer',
          askedBy: 'timer',
          title: schedule.summary,
          text: timerTrigger({ kind: 'schedule', note: schedule.summary, itemId: null, at: now })
        },
        advance
      )
      if (admitted && bot.channels.includes('pull-requests') && this.deps.prSweep) {
        const sweep = this.deps.prSweep
          .runIfDue()
          .catch((error: unknown) =>
            this.warn('the PR sweep failed; the schedule still runs', { error: String(error) })
          )
        await settleWithin(sweep, PR_SWEEP_MS)
      }
    }
  }

  /**
   * Writes only the schedule's next run onto the bot as it is now, so a pause or edit isn't undone.
   * With `confirmedAt` and `due`, only while the schedule is still the one that fell due.
   */
  private saveNextRun(botId: string, after: number, confirmedAt?: number, due?: number): boolean {
    const bot = this.deps.runtime.store.getBot(botId)
    if (bot === null || bot.schedule === null || bot.schedule.confirmedAt === null) {
      return false
    }
    if (
      confirmedAt !== undefined &&
      (bot.schedule.confirmedAt !== confirmedAt || bot.schedule.nextRunAt !== due)
    ) {
      return false
    }
    let nextRunAt: number | null
    try {
      nextRunAt = nextAutomationOccurrenceAfter(
        bot.schedule.rrule,
        bot.schedule.confirmedAt,
        after,
        bot.schedule.timezone
      )
    } catch {
      nextRunAt = null
    }
    this.deps.runtime.store.saveBot({ ...bot, schedule: { ...bot.schedule, nextRunAt } })
    return true
  }

  /** The soonest this bot will next be woken by Quirky, or null when nothing is set to wake it. */
  nextWake(botId: string): number | null {
    const { runtime } = this.deps
    const candidates = [
      runtime.deliveries.nextAvailableAt(botId),
      runtime.store.getBot(botId)?.schedule?.nextRunAt ?? null,
      ...runtime.store
        .listPendingWaits(botId)
        .filter((wait) => !wait.expiryOnly)
        .map((wait) => wait.dueAt)
    ].filter((at): at is number => at !== null)
    return candidates.length === 0 ? null : Math.max(this.now(), Math.min(...candidates))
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
