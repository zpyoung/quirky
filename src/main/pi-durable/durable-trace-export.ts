// Reads what a Pi Durable worker committed and exports it as trajectory events. The worker's
// saved entries are the only history it trusts: what a live partial showed, or what the chat
// later drew from it, is never reconstructed here. Export is optional beside execution: a
// frame that cannot be stored after bounded retries settles as an explicit gap, never a hang.

import { TRAJECTORY_BATCH_LIMIT, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type {
  TraceCollectionGate,
  TraceCollectionGrant,
  TraceCollectionScope
} from '../trajectory-capture/trace-collection-gate'
import { sealTraceEvent, traceToken } from '../trajectory-capture/trace-event-envelope'
import { failureName } from '../trace-observation/trace-failure-name'
import type { PiDurableModelCallFact } from './durable-model-requests'
import type { PiDurableChatEvent, PiDurableChatFrame } from './durable-worker-protocol'
import {
  boundedAccept,
  boundedGate,
  launchFact,
  modelCallFacts,
  settlementFact,
  toolFact,
  withdrawnFact,
  type FactBody,
  type LastCall,
  type TraceFactInput
} from './durable-trace-facts'
import { readCursorState, saveCursorState } from './durable-trace-export-cursor'

const MAX_PENDING_JOBS = 4
const REMEMBERED = 1024
const DEFAULT_RETRY_DELAY_MS = 250
const DEFAULT_MAX_ATTEMPTS = 6

const NOT_REPORTED = { unknown: 'not_reported' } as const

type TraceJob = {
  cursor: number | null
  facts: TraceFactInput[]
  hasLaunch: boolean
  attempts: number
  gapOnly: boolean
  modelCall?: PiDurableModelCallFact
  callBuilt?: boolean
  callTurnKey?: string | null
  callPrevious?: LastCall | null
  usageFact?: TraceFactInput
}

type OpenRun = { requests: string[] }

export type DurableTraceExportDeps = {
  gate: TraceCollectionGate
  scope: TraceCollectionScope
  directory: string
  generation: string
  producer: string
  producerVersion: string | null
  origin: 'new' | 'resume'
  attempt: string
  /** The turn that shows a run in the chat, by which the chat finds its trace. */
  turnIdOf: (run: number) => string
  log: (message: string, error?: unknown) => void
  now?: () => number
  retryDelayMs?: number
  maxAttempts?: number
  callTimeoutMs?: number
}

// oxlint-disable-next-line typescript/consistent-indexed-object-style
function boundRecord(record: { [key: string]: unknown }): void {
  const keys = Object.keys(record)
  for (let at = 0; keys.length - REMEMBERED > at; at += 1) {
    delete record[keys[at] ?? '']
  }
}

export class DurableTraceExport {
  private readonly now: () => number
  private readonly retryDelayMs: number
  private readonly maxAttempts: number
  private readonly callTimeoutMs: number
  private readonly queue: TraceJob[] = []
  private readonly waiters: { cursor: number; resolve: (value?: unknown) => void }[] = []
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private runs: { [run: string]: OpenRun } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private requestRun: { [request: string]: number } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private settledRuns: { [run: string]: boolean } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private uncommittedRuns: { [run: string]: boolean } = Object.create(null)
  // The call before each attempt's first admitted report. A later correction reuses that
  // predecessor instead of linking to whatever call is latest when it happens to land.
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private callPredecessors: { [attempt: string]: LastCall | null } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private lastCallByTurn: { [turn: string]: { attempt: string; end: string } } = Object.create(null)
  private sequence = 0
  private settledCursor: number
  private sealedCursor: number
  private droppedThrough: number
  private gapPending: boolean
  private openRun: number | null = null
  private launchKept = false
  private pumping = false
  private closed = false
  private droppedFacts = 0
  private retryTimer: NodeJS.Timeout | null = null

  constructor(private readonly deps: DurableTraceExportDeps) {
    this.now = deps.now ?? Date.now
    this.retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
    this.maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
    this.callTimeoutMs = deps.callTimeoutMs ?? 5000
    const state = readCursorState(deps.directory)
    this.settledCursor = state.cursor
    this.sealedCursor = state.cursor
    this.droppedThrough = state.gap
    this.gapPending = state.gap > 0
  }

  observe(frame: PiDurableChatFrame): void {
    if (this.closed) {
      return
    }
    if (this.sealedCursor >= frame.cursor) {
      void this.pump(true)
      return
    }
    if (this.queue.length >= MAX_PENDING_JOBS) {
      this.coalesce()
    }
    if (this.queue.length >= MAX_PENDING_JOBS) {
      this.sealedCursor = frame.cursor
      this.queue.push({
        cursor: frame.cursor,
        facts: [],
        hasLaunch: false,
        attempts: 0,
        gapOnly: true
      })
      void this.pump(true)
      return
    }
    const facts: TraceFactInput[] = []
    for (const event of frame.events) {
      facts.push(...this.factsFor(event))
    }
    this.sealedCursor = frame.cursor
    this.queue.push({ cursor: frame.cursor, facts, hasLaunch: false, attempts: 0, gapOnly: false })
    void this.pump(true)
  }

  modelCall(fact: PiDurableModelCallFact): void {
    if (this.closed) {
      return
    }
    // Counted from the fact's own shape; facts are built only when the job is admitted, so a
    // dropped or refused receipt leaves no tracker state behind and can be offered again as new.
    const known =
      (fact.kind === 'delegate' ? 2 : 0) +
      (fact.kind === 'compaction' ? 1 : 0) +
      (fact.spent ? 1 : 0)
    if (known === 0) {
      return
    }
    if (this.queue.length >= MAX_PENDING_JOBS) {
      this.droppedFacts += known
      this.gapPending = true
      this.deps.log(`Trace export dropped ${known} model-call fact(s)`)
      return
    }
    this.queue.push({
      cursor: null,
      facts: [],
      hasLaunch: false,
      attempts: 0,
      gapOnly: false,
      modelCall: fact
    })
    void this.pump()
  }

  settledThrough(cursor: number) {
    if (this.closed || this.settledCursor >= cursor) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.waiters.push({ cursor, resolve: () => resolve(undefined) })
    })
  }

  close(): void {
    this.closed = true
    this.queue.length = 0
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve()
    }
  }

  private coalesce(): void {
    const kept = this.queue.filter((job, index) => index === 0 || job.cursor === null)
    if (kept.length === this.queue.length) {
      return
    }
    this.gapPending = true
    this.deps.log('Trace export superseded queued frames; the newest frame carries their entries')
    this.queue.splice(0, this.queue.length, ...kept)
  }

  private factsFor(event: PiDurableChatEvent): TraceFactInput[] {
    switch (event.kind) {
      case 'run':
        this.noteRun(event.run, event.requests)
        return []
      case 'answer':
        if (!event.done) {
          this.markUncommitted()
        }
        return []
      case 'tool':
        if (event.state === 'running') {
          this.markUncommitted()
          return []
        }
        return [toolFact(event, this.openRun)]
      case 'retry':
        this.markUncommitted()
        return []
      case 'run-ended':
        return this.settlementFacts(event.run, event.reason)
      case 'withdrawn':
        return [withdrawnFact(event.request)]
    }
  }

  private markUncommitted(): void {
    if (this.openRun !== null) {
      this.uncommittedRuns[String(this.openRun)] = true
    }
  }

  private noteRun(run: number, requests: string[]): void {
    this.openRun = run
    const held = this.runs[String(run)]
    const open: OpenRun = held ?? { requests: [] }
    for (const request of requests) {
      if (!open.requests.includes(request)) {
        open.requests.push(request)
      }
      this.requestRun[request] = run
    }
    this.runs[String(run)] = open
    boundRecord(this.requestRun)
  }

  private settlementFacts(run: number, reason: string | null): TraceFactInput[] {
    if (this.settledRuns[String(run)] === true) {
      return []
    }
    this.settledRuns[String(run)] = true
    boundRecord(this.settledRuns)
    const held = this.runs[String(run)]
    if (held) {
      // requestRun stays: a cost can settle after its turn, and still belongs to that turn.
      delete this.runs[String(run)]
    }
    if (this.openRun === run) {
      this.openRun = null
    }
    const missing: string[] = []
    if (!held) {
      missing.push('capture_started_late')
    }
    if (this.uncommittedRuns[String(run)] === true) {
      missing.push('uncommitted_activity')
      delete this.uncommittedRuns[String(run)]
    }
    return [settlementFact(run, reason, missing)]
  }

  private buildModelCallFacts(fact: PiDurableModelCallFact) {
    const run = fact.requests
      .map((request) => this.requestRun[request] ?? null)
      .find((value) => value !== null)
    const turnKey = run === null || run === undefined ? null : `run:${run}`
    const held = this.callPredecessors[fact.attempt]
    const last = turnKey === null ? null : (this.lastCallByTurn[turnKey] ?? null)
    const previous = held !== undefined ? held : last?.attempt === fact.attempt ? null : last
    return { facts: modelCallFacts(fact, run ?? null, previous), turnKey, previous }
  }

  // Builds a model-call job's facts once, at admission, without touching call order. The order
  // is committed by applyCallOrder only after the usage record's own receipt succeeds.
  private admitModelCall(job: TraceJob): TraceFactInput[] {
    if (job.callBuilt || job.modelCall === undefined) {
      return job.facts
    }
    const fact = job.modelCall
    const built = this.buildModelCallFacts(fact)
    if (this.droppedFacts > 0 && built.facts[0]) {
      built.facts[0].missing = [...built.facts[0].missing, 'queue_dropped']
      this.droppedFacts = 0
    }
    job.facts = built.facts
    job.callBuilt = true
    job.callTurnKey = built.turnKey
    job.callPrevious = built.previous
    if (fact.spent) {
      job.usageFact = built.facts.find((held) => held.name === `usage:${fact.attempt}`)
    }
    return job.facts
  }

  private applyCallOrder(job: TraceJob): void {
    const fact = job.modelCall
    if (fact === undefined || !fact.spent || this.callPredecessors[fact.attempt] !== undefined) {
      return
    }
    this.callPredecessors[fact.attempt] = job.callPrevious ?? null
    boundRecord(this.callPredecessors)
    if (job.callTurnKey !== null && job.callTurnKey !== undefined) {
      this.lastCallByTurn[job.callTurnKey] = { attempt: fact.attempt, end: fact.end }
      boundRecord(this.lastCallByTurn)
    }
  }

  private async pump(force = false) {
    if (this.pumping || this.closed) {
      return
    }
    if (this.retryTimer !== null) {
      if (!force) {
        return
      }
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.pumping = true
    try {
      while (this.queue.length > 0 && !this.closed) {
        const job = this.queue[0]
        if (job === undefined) {
          break
        }
        try {
          if (job.gapOnly) {
            this.queue.shift()
            await this.settleJob(job, true)
            continue
          }
          if (job.facts.length > 0 || job.modelCall !== undefined || !this.launchKept) {
            const grant = await boundedGate(this.deps.gate, this.deps.scope, this.callTimeoutMs)
            if (grant === null) {
              if (job.hasLaunch) {
                this.launchKept = false
              }
              this.queue.shift()
              await this.settleJob(job, false)
              continue
            }
            const outcome = await this.deliver(grant, job)
            if (outcome === 'ended') {
              if (job.hasLaunch) {
                this.launchKept = false
              }
              this.queue.shift()
              await this.settleJob(job, false)
              continue
            }
          }
          this.queue.shift()
          await this.settleJob(job, false)
        } catch (error) {
          job.attempts += 1
          this.deps.log(`Trace export was not stored: ${failureName(error)}`)
          if (job.attempts >= this.maxAttempts) {
            this.queue.shift()
            await this.settleJob(job, true)
            continue
          }
          const delay = Math.min(this.retryDelayMs * 2 ** (job.attempts - 1), this.retryDelayMs * 8)
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null
            void this.pump(true)
          }, delay)
          this.retryTimer.unref()
          break
        }
      }
    } finally {
      this.pumping = false
    }
  }

  private async deliver(grant: TraceCollectionGrant, job: TraceJob) {
    const facts = job.modelCall !== undefined ? this.admitModelCall(job) : job.facts
    if (!this.launchKept && !job.hasLaunch) {
      facts.unshift(launchFact(this.deps.generation, this.deps.origin, this.deps.producer))
      job.hasLaunch = true
    }
    if (this.gapPending && facts[0]) {
      facts[0].missing = [...facts[0].missing, 'queue_dropped']
      this.gapPending = false
      this.droppedThrough = 0
    }
    const events: TrajectoryEvent[] = []
    let usageIndex = -1
    let unreadable = 0
    for (const fact of facts) {
      const event = this.seal(grant, fact)
      if (event !== null) {
        if (fact === job.usageFact) {
          usageIndex = events.length
        }
        events.push(event)
      } else {
        unreadable += 1
      }
    }
    if (unreadable > 0) {
      this.deps.log(`Trace export could not seal ${unreadable} fact(s)`)
    }
    let launchAccepted = false
    let usageStatus: string | null = null
    for (let from = 0; events.length > from; from += TRAJECTORY_BATCH_LIMIT) {
      const receipts = await boundedAccept(
        grant,
        events.slice(from, from + TRAJECTORY_BATCH_LIMIT),
        this.callTimeoutMs
      )
      if (receipts === null) {
        return 'ended'
      }
      if (usageIndex >= from && receipts.length > usageIndex - from) {
        usageStatus = receipts[usageIndex - from]?.status ?? null
      }
      if (from === 0 && job.hasLaunch) {
        const first = receipts[0]
        launchAccepted =
          first !== undefined &&
          first.status !== 'rejected' &&
          first.status !== 'dropped' &&
          first.status !== 'skipped'
      }
      const refused = receipts.filter(
        (receipt) => receipt.status === 'rejected' || receipt.status === 'dropped'
      ).length
      if (refused > 0) {
        this.deps.log(`Trace export refused ${refused} fact(s)`)
        this.gapPending = true
        if (job.cursor !== null && job.cursor > this.droppedThrough) {
          this.droppedThrough = job.cursor
        }
      }
    }
    if (job.hasLaunch) {
      this.launchKept = launchAccepted
    }
    const admitted = ['accepted', 'revised', 'duplicate'].includes(usageStatus ?? '')
    if (admitted) {
      this.applyCallOrder(job)
    }
    return 'delivered'
  }

  private seal(grant: TraceCollectionGrant, fact: TraceFactInput): TrajectoryEvent | null {
    const key = grant.fingerprintKey
    const body: FactBody = { ...fact.body }
    for (const field of ['call', 'inference', 'task', 'retryOf']) {
      const value = body[field]
      if (typeof value === 'string') {
        body[field] = traceToken(key, value)
      }
    }
    this.sequence += 1
    return sealTraceEvent(
      {
        name: fact.name,
        revision: fact.revision,
        sequence: this.sequence,
        observedAt: new Date(this.now()).toISOString(),
        turn: typeof fact.turn === 'number' ? this.deps.turnIdOf(fact.turn) : fact.turn,
        branch: NOT_REPORTED,
        actor: fact.actor,
        span: traceToken(key, fact.span),
        parentSpan:
          typeof fact.parentSpan === 'string' ? traceToken(key, fact.parentSpan) : fact.parentSpan,
        missing: fact.missing,
        body
      },
      {
        project: grant.scope.project,
        fingerprintKey: key,
        host: grant.scope.host,
        session: grant.scope.session,
        attempt: this.deps.attempt
      },
      {
        source: 'pi-durable-host',
        epoch: this.deps.generation,
        producer: this.deps.producer,
        producerVersion: this.deps.producerVersion
      }
    )
  }

  private async settleJob(job: TraceJob, gap: boolean) {
    if (this.closed) {
      return
    }
    if (job.cursor !== null && job.cursor > this.settledCursor) {
      this.settledCursor = job.cursor
    }
    if (gap) {
      this.gapPending = true
      if (job.cursor !== null && job.cursor > this.droppedThrough) {
        this.droppedThrough = job.cursor
      }
    }
    try {
      await saveCursorState(this.deps.directory, {
        cursor: this.settledCursor,
        gap: this.droppedThrough
      })
    } catch (error) {
      this.deps.log(`Trace export cursor was not saved: ${failureName(error)}`)
    }
    const remaining: { cursor: number; resolve: (value?: unknown) => void }[] = []
    for (const waiter of this.waiters) {
      if (this.settledCursor >= waiter.cursor) {
        waiter.resolve()
      } else {
        remaining.push(waiter)
      }
    }
    this.waiters.splice(0, this.waiters.length, ...remaining)
  }
}
