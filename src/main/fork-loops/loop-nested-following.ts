import type { LoopBudgetLedger } from './loop-budget-ledger'
import { isUnmeasured } from './loop-budget-records'
import type { LoopBudgetStore } from './loop-budget-store'
import type { StoredLoop } from './loop-database'
import type { FoundStart, NestedAgents } from './loop-nested-agents'
import { bindNestedSource, dropNestedRun, reopenNestedRun } from './loop-nested-spending'
import {
  isAtWork,
  type LoopNestedWorkStore,
  type NestedSeen,
  type NestedSession,
  type NestedSessionPatch
} from './loop-nested-work-store'
import type { LoopStore } from './loop-store'
import type { ProviderSessionCost } from '../usage/provider-session-cost'
import type { NestedAddress } from './loop-nested-start'

export const NOTHING_SPENT: ProviderSessionCost = { costUsd: 0, isPartial: false }

const POLL_MS = 60_000
/** A terminal's agent names its session within seconds, and nothing can be read before. */
const NAMING_POLL_MS = 1000
const NAMING_MS = 2 * 60_000
/** A shell runs before its agent can be recognized in it. Later, not being able to tell counts. */
const RECOGNIZING_MS = 60_000
/** A terminal outlives its agent for a moment, and what the agent did is only known once it closed. */
const LOST_SIGHT_MS = 60_000
/** What an agent used is often written a moment after it comes to rest. */
const SETTLING_MS = 10_000
const CLOSE_AFTER_MS = 60_000
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000

type RunKey = Pick<NestedSession, 'loopId' | 'opId'>
type Placed = NestedSession & { address: NestedAddress }

export type LoopNestedFollowingDeps = {
  loops: Pick<LoopStore, 'getLoop'>
  store: LoopNestedWorkStore
  budget: LoopBudgetStore
  ledger: Pick<LoopBudgetLedger, 'readLateUsage' | 'read'>
  agents: NestedAgents
  changed(loopId: string): void
  now(): number
}

function isPlaced(session: NestedSession): session is Placed {
  return session.address !== null
}

function isResting(seen: NestedSeen): boolean {
  return seen === 'idle' || seen === 'exited'
}

/**
 * Whether an agent rested for a while after its loop ended. What it does next isn't the loop's
 * work, though usage of its earlier work may still arrive.
 */
export function isLetGo({ lastSeen, finalSeenAt }: NestedSession, now: number): boolean {
  return isResting(lastSeen) && finalSeenAt !== null && now - finalSeenAt >= CLOSE_AFTER_MS
}

function isOver(loop: StoredLoop | null): boolean {
  return loop === null || loop.state === 'completed' || loop.state === 'stopped'
}

/** Follows the started agents of every loop until nothing they do is charged to it any more. */
export class LoopNestedFollowing {
  /** Being started by this process, so nobody else may look for them yet. */
  private readonly inStart = new Set<string>()
  private readonly restingSince = new Map<string, number>()
  private readonly lostSince = new Map<string, number>()
  private readonly readAt = new Map<string, number>()
  private readonly rounds = new Map<string, Promise<void>>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private isClosed = false

  constructor(private readonly deps: LoopNestedFollowingDeps) {}

  /** Finishes the stops that an earlier process still owed, and follows what is left. */
  recover(): void {
    const { store, loops } = this.deps
    const asked = store.openSessions().filter(({ stop }) => stop === 'requested')
    for (const loopId of new Set(asked.map((session) => session.loopId))) {
      if (isOver(loops.getLoop(loopId))) {
        this.loopEnded(loopId)
      } else {
        this.withdrawStops(loopId)
      }
    }
    this.schedule()
  }

  /** For a loop that came back paused instead of ending, so its stop never happened. */
  withdrawStops(loopId: string): void {
    for (const session of this.deps.store.openSessions(loopId)) {
      if (session.stop === 'requested') {
        this.deps.store.updateSession(session, { stop: null })
      }
    }
  }

  close(): void {
    this.isClosed = true
    if (this.timer) {
      clearTimeout(this.timer)
    }
  }

  starting({ opId }: RunKey): void {
    this.inStart.add(opId)
  }

  settled({ opId }: RunKey): void {
    this.inStart.delete(opId)
    this.schedule()
  }

  /** Stops what was asked to stop. An agent only counts as stopped with proof. */
  loopEnded(loopId: string): void {
    const { store, agents, changed } = this.deps
    const asked = store
      .openSessions(loopId)
      .filter(isPlaced)
      .filter(({ stop }) => stop === 'requested')
    void Promise.all(
      asked.map(async (session) => {
        const isProven = await agents.stop(session).catch(() => false)
        if (!this.isClosed) {
          store.updateSession(
            session,
            isProven ? { stop: 'proven', lastSeen: 'exited' } : { stop: 'unproven' }
          )
        }
      })
    )
      .then(() => (asked.length > 0 && !this.isClosed ? this.refresh(loopId) : undefined))
      .then(() => {
        if (asked.length > 0 && !this.isClosed) {
          changed(loopId)
        }
        this.schedule()
      })
      .catch((error: unknown) => {
        console.warn(`[loops] could not stop what loop ${loopId} started:`, error)
      })
  }

  /** Two callers share a round, but one that needs every reading never gets less. */
  async refresh(
    loopId: string,
    options: { readsAll: boolean } = { readsAll: false }
  ): Promise<void> {
    const running = this.rounds.get(loopId)
    if (running) {
      await running
      if (!options.readsAll) {
        return
      }
    }
    const round = this.follow(loopId, options.readsAll).finally(() => {
      if (this.rounds.get(loopId) === round) {
        this.rounds.delete(loopId)
      }
    })
    this.rounds.set(loopId, round)
    await round
  }

  private async follow(loopId: string, readsAll: boolean): Promise<void> {
    const { loops, store, ledger, agents, changed } = this.deps
    const open = store.openSessions(loopId)
    if (open.length === 0) {
      return
    }
    await Promise.all(open.map((session) => this.locate(session)))
    const loop = loops.getLoop(loopId)
    if (!loop || this.isClosed) {
      return
    }
    const seen = new Map<string, { session: Placed; seen: NestedSeen }>()
    await Promise.all(
      store
        .openSessions(loopId)
        .filter(isPlaced)
        .map(async (session) => {
          const now = await agents.look(session).catch((): NestedSeen => 'unknown')
          if (now !== 'unknown') {
            this.lostSince.delete(session.opId)
          }
          seen.set(session.opId, {
            session,
            seen: now === 'unknown' ? this.unrecognizedState(session) : now
          })
        })
    )
    if (this.isClosed) {
      return
    }
    for (const [opId, { session, seen: now }] of seen) {
      if (isAtWork(now) && isLetGo(session, this.deps.now())) {
        store.updateSession(session, { closedAt: this.deps.now() })
        seen.delete(opId)
      } else if (isAtWork(now) && !this.inStart.has(opId)) {
        // before its cost rises, or that would read as work nobody can measure
        store.updateSession(session, { lastSeen: now })
      }
    }
    seen.forEach(({ session }) => {
      // what is only being told to go on may still refuse
      if (!this.inStart.has(session.opId)) {
        this.bind(session)
      }
    })
    const due = new Set(
      [...seen.values()]
        .filter((each) => readsAll || this.isReadDue(each.session, each.seen))
        .map(({ session }) => session.opId)
    )
    const incomplete: { opId: string; sourceKey: string }[] = []
    const hasRisen =
      due.size > 0 &&
      (await ledger.readLateUsage(loop, async ({ opId, sourceKey }) => {
        const found = due.has(opId) ? seen.get(opId) : undefined
        const session = found && store.session(loopId, opId)
        const total = session && isPlaced(session) && (await agents.costOf(session, sourceKey))
        if (!total) {
          return null
        }
        const isFinal = isResting(found.seen)
        if (isFinal && total.isPartial) {
          incomplete.push({ opId, sourceKey })
        }
        return { ...total, isFinal }
      }))
    if (this.isClosed) {
      return
    }
    if (incomplete.length > 0) {
      this.deps.budget.update(loopId, (transaction) =>
        incomplete.forEach(({ opId, sourceKey }) => reopenNestedRun(transaction, opId, sourceKey))
      )
    }
    due.forEach((opId) => this.readAt.set(opId, this.deps.now()))
    const { state } = ledger.read(loop)
    let isNews = hasRisen
    for (const { session, seen: now } of seen.values()) {
      const record = state.operations[session.opId]
      const isMeasured = record !== undefined && !isUnmeasured(record, 'costMicros')
      const lastSeen = this.settledState(session, now, isMeasured)
      const micros = isMeasured ? sumOf(record.readings) : null
      const patch: NestedSessionPatch = {
        lastSeen,
        ...(isOver(loop) ? this.closing(session, lastSeen, micros) : {})
      }
      if (!this.inStart.has(session.opId)) {
        store.updateSession(session, patch)
        isNews ||= lastSeen !== session.lastSeen
      }
    }
    if (isNews) {
      changed(loopId)
    }
  }

  private unrecognizedState({ opId, lastSeen, address }: Placed): NestedSeen {
    if (lastSeen === 'exited') {
      // a closed terminal is forgotten after a while, which doesn't bring its agent back
      return 'exited'
    }
    const now = this.deps.now()
    if (lastSeen === 'starting') {
      // both are saved, so a restart gives it no more time
      return Math.abs(now - Date.parse(address.startedAt)) < RECOGNIZING_MS ? 'starting' : 'unknown'
    }
    const since = this.lostSince.get(opId) ?? now
    this.lostSince.set(opId, since)
    return isAtWork(lastSeen) && now - since < LOST_SIGHT_MS ? lastSeen : 'unknown'
  }

  /** Keeps an agent at work for a moment after it came to rest, until its usage is there. */
  private settledState(session: NestedSession, seen: NestedSeen, isMeasured: boolean): NestedSeen {
    const { opId, lastSeen } = session
    if (!isResting(seen)) {
      this.restingSince.delete(opId)
      return seen
    }
    const since = this.restingSince.get(opId) ?? this.deps.now()
    this.restingSince.set(opId, since)
    return isAtWork(lastSeen) && !isMeasured && this.deps.now() - since < SETTLING_MS
      ? lastSeen
      : seen
  }

  /** After its loop ended, an agent is let go once two readings a while apart agree. */
  private closing(session: Placed, seen: NestedSeen, micros: number | null): NestedSessionPatch {
    const now = this.deps.now()
    if (isAtWork(seen)) {
      return { finalMicros: null, finalSeenAt: null }
    }
    if (session.finalSeenAt === null || session.finalMicros !== micros) {
      return { finalMicros: micros, finalSeenAt: now }
    }
    const isSettled = isResting(seen) && micros !== null
    return now - session.finalSeenAt >= (isSettled ? CLOSE_AFTER_MS : GIVE_UP_AFTER_MS)
      ? { closedAt: now }
      : {}
  }

  /** Looks up an agent whose start an earlier process, or a lost answer, never confirmed. */
  private async locate(session: NestedSession): Promise<void> {
    if (session.address || this.inStart.has(session.opId)) {
      return
    }
    const { store, budget, agents, loops } = this.deps
    const found = await agents.find(session.origin).catch((): FoundStart => 'unknown')
    if (this.isClosed || this.inStart.has(session.opId) || found === 'starting') {
      return
    }
    if (found === 'missing') {
      budget.update(session.loopId, (transaction) => {
        store.removeSession(session)
        dropNestedRun(transaction, session.opId)
      })
      return
    }
    if (found === 'unknown') {
      const isGivenUp = this.deps.now() - session.createdAt >= GIVE_UP_AFTER_MS
      const isLetGo = isGivenUp && isOver(loops.getLoop(session.loopId))
      store.updateSession(session, {
        lastSeen: 'unknown',
        ...(isLetGo ? { closedAt: this.deps.now() } : {})
      })
      return
    }
    store.updateSession(session, { address: found.address, lastSeen: 'starting' })
    if (session.stop === 'requested' && isOver(loops.getLoop(session.loopId))) {
      this.loopEnded(session.loopId)
    }
  }

  /** A new provider session in the same agent is one more source of the same work. */
  private bind(session: Placed): void {
    const { store, budget, agents } = this.deps
    const source = agents.sourceOf(session)
    if (!source) {
      return
    }
    if (source.workspaceId !== session.address.workspaceId) {
      store.updateSession(session, {
        address: { ...session.address, workspaceId: source.workspaceId }
      })
    }
    const loop = this.deps.loops.getLoop(session.loopId)
    if (loop && !budget.read(loop).state.sources[source.sourceKey]) {
      budget.update(session.loopId, (transaction) =>
        bindNestedSource(
          transaction,
          session.opId,
          source.sourceKey,
          session.address.before ?? NOTHING_SPENT
        )
      )
    }
  }

  private isReadDue(session: NestedSession, seen: NestedSeen): boolean {
    const readAt = this.readAt.get(session.opId)
    return (
      readAt === undefined ||
      this.deps.now() - readAt >= POLL_MS ||
      // came to rest, or did a moment ago and may still be writing what it used
      (isResting(seen) && !isResting(session.lastSeen))
    )
  }

  private schedule(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.isClosed) {
      return
    }
    try {
      const open = this.deps.store.openSessions()
      if (open.length === 0) {
        return
      }
      const isNaming = open.some(
        (session) =>
          isPlaced(session) &&
          session.address.surface === 'terminal' &&
          this.deps.now() - session.createdAt < NAMING_MS &&
          this.deps.agents.sourceOf(session) === null
      )
      this.timer = setTimeout(() => void this.poll(), isNaming ? NAMING_POLL_MS : POLL_MS)
      this.timer.unref()
    } catch (error) {
      console.warn('[loops] could not go on following started agents:', error)
    }
  }

  private async poll(): Promise<void> {
    this.timer = null
    try {
      const loopIds = new Set(this.deps.store.openSessions().map(({ loopId }) => loopId))
      await Promise.all([...loopIds].map((loopId) => this.refresh(loopId)))
    } catch (error) {
      console.warn('[loops] could not read what started agents have cost:', error)
    }
    this.schedule()
  }
}

function sumOf(readings: Readonly<Record<string, { costMicros: number | null }>>): number {
  return Object.values(readings).reduce((sum, { costMicros }) => sum + (costMicros ?? 0), 0)
}
