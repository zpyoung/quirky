import { mapWithConcurrency } from '../../shared/map-with-concurrency'
import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import type { StructuredAgentSessionSavedWork } from '../native-chat/agent-session-wire/structured-agent-session-saved-work'
import {
  NO_PI_DURABLE_WAKE_STARTS,
  readPiDurableSchedule,
  readPiDurableWakeStarts,
  savePiDurableWakeStarts,
  type PiDurableWakeStarts
} from './durable-saved-schedule'
import type { PiDurableSessionStorage } from './durable-session-storage'
import { isPiDurableSessionElsewhere } from './durable-worker-exit'

/** Chats read, and workers started, at the same time. */
const BATCH = 4
const LOOK_AGAIN_MS = 1_000
/** A timer stands still while the computer sleeps, so the clock is read again at least this often. */
const LONGEST_TIMER_MS = 60_000
/** After a worker that died with work left; the last one also limits a start that keeps failing. */
const RESTART_DELAYS_MS = [5_000, 30_000, 120_000]

export type PiDurableWakeChat = {
  sessionId: string
  storage: Pick<PiDurableSessionStorage, 'directory'>
}

export type PiDurableWakeScheduleDeps = {
  /** The chats to go on with: open ones that nobody stopped or put to sleep. */
  chats: () => readonly PiDurableWakeChat[]
  /** Whether a chat may go on with nobody there; throws when the spending record can't say. */
  mayGoOnUnattended: (sessionId: string) => boolean
  isRunning: (sessionId: string) => boolean
  /** Whether a person answered what the chat waits on, and no worker was told. */
  isAnswered: (chat: PiDurableWakeChat) => boolean
  /** Null until the chat host is built. */
  savedWork: () => StructuredAgentSessionSavedWork | null
  agentName: () => string
  logger: StructuredAgentSessionLogger
  restartDelaysMs?: readonly number[]
}

/**
 * Starts the worker of a chat whose saved work needs one, with no client and no message. What is
 * due is read from what each worker saved, never kept here, so a new host finds the same answer.
 */
export class PiDurableWakeSchedule {
  private readonly starting = new Set<string>()
  /** Starting chats whose saved work turned out to be one this host cannot go on with. */
  private readonly refused = new Set<string>()
  /** Chats whose spending record could not be read, so the chat and the log say it once. */
  private readonly unread = new Set<string>()
  /** When a worker of this host ended with work left; a start waits a little after that. */
  private readonly endedAt = new Map<string, number>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private pass: Promise<void> | null = null
  private isStale = false
  private isDisposed = false

  constructor(private readonly deps: PiDurableWakeScheduleDeps) {
    this.look()
  }

  dispose(): void {
    this.isDisposed = true
    if (this.timer) {
      clearTimeout(this.timer)
    }
  }

  /** A worker ended. One nobody asked to end left whatever it was doing. */
  ended(sessionId: string): void {
    this.endedAt.set(sessionId, Date.now())
    this.look()
  }

  /** The work came to rest, or a person took it up, so the next start is a first one again. */
  async settled({ sessionId, storage }: PiDurableWakeChat): Promise<void> {
    this.endedAt.delete(sessionId)
    if ((await readPiDurableWakeStarts(storage)).count > 0) {
      await savePiDurableWakeStarts(storage, NO_PI_DURABLE_WAKE_STARTS)
    }
  }

  /** The chat says why, and trying again before a person looked would only say it again. */
  async cannotGoOn({ sessionId, storage }: PiDurableWakeChat): Promise<void> {
    if (this.starting.has(sessionId)) {
      this.refused.add(sessionId)
    }
    const starts = await readPiDurableWakeStarts(storage)
    await savePiDurableWakeStarts(storage, { ...starts, count: this.delays.length + 1 })
  }

  private get delays(): readonly number[] {
    return this.deps.restartDelaysMs ?? RESTART_DELAYS_MS
  }

  /** Reads again which chats are due, as when a person answered one. */
  look(): void {
    if (this.isDisposed) {
      return
    }
    this.isStale = true
    this.pass ??= this.run()
      .catch((error: unknown) => {
        this.warn('Saved work could not be looked for', error)
        this.arm(Date.now() + LONGEST_TIMER_MS)
      })
      .finally(() => (this.pass = null))
  }

  private async run(): Promise<void> {
    // The host that mounts this agent is built after it.
    await new Promise<void>((resolve) => setImmediate(resolve))
    let next: number | null = null
    while (this.isStale && !this.isDisposed) {
      this.isStale = false
      const due = await mapWithConcurrency(this.deps.chats(), BATCH, (chat) =>
        this.visit(chat).catch((error: unknown) => {
          this.warn('Saved work was not taken up', error, chat.sessionId)
          return Date.now() + LONGEST_TIMER_MS
        })
      )
      const times = due.filter((at) => at !== null)
      next = times.length > 0 ? Math.min(...times) : null
    }
    this.arm(next)
  }

  private arm(at: number | null): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (at !== null && !this.isDisposed) {
      const wait = Math.min(Math.max(at - Date.now(), 0), LONGEST_TIMER_MS)
      this.timer = setTimeout(() => this.look(), wait)
      this.timer.unref()
    }
  }

  /** Starts the chat if it is due; answers when to look at it again, null for not at all. */
  private async visit(chat: PiDurableWakeChat): Promise<number | null> {
    const { sessionId, storage } = chat
    if (this.deps.isRunning(sessionId) || this.starting.has(sessionId)) {
      return null
    }
    const schedule = await readPiDurableSchedule(storage)
    if (!schedule || schedule.state === 'idle') {
      return null
    }
    // Read again later: a signal that comes while no worker runs changes only the saved file.
    const later = Date.now() + LONGEST_TIMER_MS
    const isAnswered = schedule.state === 'waiting' && this.deps.isAnswered(chat)
    if (schedule.state === 'waiting' && schedule.at === undefined && !isAnswered) {
      return later
    }
    const starts = await readPiDurableWakeStarts(storage)
    if (starts.count > this.delays.length) {
      return null
    }
    const at = this.dueAt(sessionId, isAnswered ? 0 : (schedule.at ?? 0), starts)
    if (at > Date.now()) {
      return at
    }
    if (await isPiDurableSessionElsewhere(storage)) {
      return later
    }
    // Asked again later: a person can approve the model, or repair the record, in between.
    if (!(await this.mayGoOn(sessionId, schedule.at))) {
      return later
    }
    await this.start(chat, starts)
    return this.deps.isRunning(sessionId) ? null : Date.now() + LOOK_AGAIN_MS
  }

  private async mayGoOn(sessionId: string, due = Date.now()): Promise<boolean> {
    try {
      const isAllowed = this.deps.mayGoOnUnattended(sessionId)
      this.unread.delete(sessionId)
      return isAllowed
    } catch (error) {
      const savedWork = this.deps.savedWork()
      if (savedWork && !this.unread.has(sessionId)) {
        this.warn('The spending record could not be read', error, sessionId)
        await savedWork.say(
          sessionId,
          `spending-unread:${due}`,
          `Quirky can't read its spending record, so ${this.deps.agentName()} doesn't go on with its saved work by itself. It does once the record can be read again.`
        )
        this.unread.add(sessionId)
      }
      return false
    }
  }

  private dueAt(sessionId: string, wanted: number, starts: PiDurableWakeStarts): number {
    const ended = this.endedAt.get(sessionId)
    const [first] = this.delays
    if (starts.count > 0) {
      return Math.max(wanted, starts.at + this.delays[starts.count - 1])
    }
    return ended === undefined ? wanted : Math.max(wanted, ended + first)
  }

  private async start(chat: PiDurableWakeChat, starts: PiDurableWakeStarts): Promise<void> {
    const { sessionId, storage } = chat
    const savedWork = this.deps.savedWork()
    if (!savedWork) {
      return
    }
    const { count } = starts
    const at = Date.now()
    const since = count === 0 ? at : starts.since
    const key = `wake:${since}`
    if (count === this.delays.length) {
      await savePiDurableWakeStarts(storage, { count: count + 1, at, since })
      await savedWork.say(
        sessionId,
        `${key}:given-up`,
        `${this.deps.agentName()} stopped ${count} times in a row while going on with its saved work, so Quirky no longer starts it by itself. Nothing it saved is lost. Send a message to try again.`
      )
      return
    }
    // Counted before it starts: a host that dies with it still knows how often it tried.
    await savePiDurableWakeStarts(storage, { count: count + 1, at, since })
    this.starting.add(sessionId)
    try {
      await savedWork.start(sessionId, key, () => this.refused.has(sessionId))
    } finally {
      this.starting.delete(sessionId)
      this.refused.delete(sessionId)
    }
  }

  private warn(message: string, error: unknown, sessionId?: string): void {
    this.deps.logger.warn(`${this.deps.agentName()}: ${message}`, {
      scope: 'pi-durable-wakes',
      ...(sessionId ? { sessionId } : {}),
      error
    })
  }
}
