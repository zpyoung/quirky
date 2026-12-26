// Reads what a Pi Durable worker committed and exports it as trajectory events. The worker's
// saved entries are the only history it trusts: what a live partial showed, or what the chat
// later drew from it, is never reconstructed here.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TRAJECTORY_BATCH_LIMIT, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { plainToken } from '../../shared/agent-trajectory/trajectory-token'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'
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
  modelCallFacts,
  type FactBody,
  type ParentValue,
  type TraceFactInput,
  type TurnValue
} from './durable-trace-model-facts'

const CURSOR_FILE = 'trace-export-cursor.json'
const MAX_PENDING_JOBS = 4
const REMEMBERED = 1024

const NOT_REPORTED = { unknown: 'not_reported' } as const
const TURN_NOT_KNOWN = { unknown: 'turn_not_known' } as const

type TraceJob = {
  cursor: number | null
  facts: TraceFactInput[]
  hasLaunch: boolean
}

type OpenRun = { requests: string[] }
type CommittedTool = {
  tool: number
  name: string
  state: 'running' | 'completed' | 'failed'
}

export type DurableTraceExportDeps = {
  gate: TraceCollectionGate
  scope: TraceCollectionScope
  directory: string
  generation: string
  producer: string
  producerVersion: string | null
  origin: 'new' | 'resume'
  attempt: string
  log: (message: string, error?: unknown) => void
  now?: () => number
}

function readCursor(directory: string): number {
  const file = join(directory, CURSOR_FILE)
  if (!existsSync(file)) {
    return 0
  }
  try {
    const parsed: { cursor?: unknown } = JSON.parse(readFileSync(file, 'utf8'))
    const cursor = parsed?.cursor
    return typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0
  } catch {
    return 0
  }
}

// oxlint-disable-next-line typescript/consistent-indexed-object-style
function boundRecord(record: { [key: string]: unknown }): void {
  if (Object.keys(record).length > REMEMBERED) {
    for (const key of Object.keys(record)) {
      delete record[key]
    }
  }
}

export class DurableTraceExport {
  private readonly now: () => number
  private readonly queue: TraceJob[] = []
  private readonly waiters: { cursor: number; resolve: (value?: unknown) => void }[] = []
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private runs: { [run: string]: OpenRun } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private requestRun: { [request: string]: number } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private settledRuns: { [run: string]: boolean } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private usageRevisions: { [attempt: string]: number } = Object.create(null)
  // oxlint-disable-next-line typescript/consistent-indexed-object-style
  private lastCallByTurn: { [turn: string]: { attempt: string; end: string } } = Object.create(null)
  private sequence = 0
  private settledCursor: number
  private sealedCursor: number
  private openRun: number | null = null
  private launchKept = false
  private pumping = false
  private closed = false
  private droppedFacts = 0

  constructor(private readonly deps: DurableTraceExportDeps) {
    this.now = deps.now ?? Date.now
    this.settledCursor = readCursor(deps.directory)
    this.sealedCursor = this.settledCursor
  }

  observe(frame: PiDurableChatFrame): void {
    if (this.closed || this.sealedCursor >= frame.cursor) {
      return
    }
    if (this.queue.length >= MAX_PENDING_JOBS) {
      this.deps.log('Trace export queue was full; the worker will send these entries again')
      return
    }
    const facts: TraceFactInput[] = []
    for (const event of frame.events) {
      facts.push(...this.factsFor(event))
    }
    this.sealedCursor = frame.cursor
    this.queue.push({ cursor: frame.cursor, facts, hasLaunch: false })
    void this.pump()
  }

  modelCall(fact: PiDurableModelCallFact): void {
    if (this.closed) {
      return
    }
    const facts = this.factsForModelCall(fact)
    if (facts.length === 0) {
      return
    }
    if (this.queue.length >= MAX_PENDING_JOBS) {
      this.droppedFacts += facts.length
      this.deps.log(`Trace export dropped ${facts.length} model-call fact(s)`)
      return
    }
    if (this.droppedFacts > 0 && facts[0]) {
      facts[0].missing = [...facts[0].missing, 'queue_dropped']
      this.droppedFacts = 0
    }
    this.queue.push({ cursor: null, facts, hasLaunch: false })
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
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve()
    }
  }

  private factsFor(event: PiDurableChatEvent): TraceFactInput[] {
    switch (event.kind) {
      case 'run':
        this.noteRun(event.run, event.requests)
        return []
      case 'answer':
        return []
      case 'tool':
        return event.state === 'running' ? [] : [this.toolFact(event)]
      case 'retry':
        return []
      case 'run-ended':
        return this.settlementFacts(event.run, event.reason)
      case 'withdrawn':
        return [this.withdrawnFact(event.request)]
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

  private turnOf(run: number | null): TurnValue {
    return run === null ? TURN_NOT_KNOWN : `run:${run}`
  }

  private parentOf(run: number | null): ParentValue {
    return run === null ? TURN_NOT_KNOWN : `turn:${run}`
  }

  private toolFact(event: CommittedTool): TraceFactInput {
    const run = this.openRun
    const missing = ['tool_start']
    if (run === null) {
      missing.push('turn_not_known')
    }
    return {
      name: `tool:${event.tool}`,
      revision: 1,
      body: {
        type: 'tool',
        phase: 'ended',
        call: `tool:${event.tool}`,
        name: plainToken(event.name) === null ? { unknown: 'unreadable_name' } : event.name,
        outcome: event.state === 'failed' ? 'failure' : 'success',
        durationMs: { unknown: 'duration_not_reported' }
      },
      turn: this.turnOf(run),
      span: `tool:${event.tool}`,
      parentSpan: this.parentOf(run),
      missing,
      actor: 'agent'
    }
  }

  private settlementFacts(run: number, reason: string | null): TraceFactInput[] {
    if (this.settledRuns[String(run)] === true) {
      return []
    }
    this.settledRuns[String(run)] = true
    boundRecord(this.settledRuns)
    const held = this.runs[String(run)]
    if (held) {
      for (const request of held.requests) {
        delete this.requestRun[request]
      }
      delete this.runs[String(run)]
    }
    if (this.openRun === run) {
      this.openRun = null
    }
    const missing: string[] = []
    if (!held) {
      missing.push('capture_started_late')
    }
    return [
      {
        name: `settled-turn:${run}`,
        revision: 1,
        body: {
          type: 'settlement',
          target: 'turn',
          outcome: reason === null ? 'success' : reason === 'aborted' ? 'cancellation' : 'failure'
        },
        turn: `run:${run}`,
        span: `settled:${run}`,
        parentSpan: null,
        missing,
        actor: 'host'
      }
    ]
  }

  private withdrawnFact(request: string): TraceFactInput {
    return {
      name: `withdrawn:${request}`,
      revision: 1,
      body: { type: 'intervention', action: 'stop' },
      turn: TURN_NOT_KNOWN,
      span: `withdrawn:${request}`,
      parentSpan: null,
      missing: ['turn_not_known'],
      actor: 'host'
    }
  }

  private factsForModelCall(fact: PiDurableModelCallFact): TraceFactInput[] {
    const run = fact.requests
      .map((request) => this.requestRun[request] ?? null)
      .find((value) => value !== null)
    const turnKey = run === null || run === undefined ? null : `run:${run}`
    const previous = turnKey === null ? null : (this.lastCallByTurn[turnKey] ?? null)
    let revision = 0
    if (fact.spent) {
      revision = (this.usageRevisions[fact.attempt] ?? 0) + 1
      this.usageRevisions[fact.attempt] = revision
      boundRecord(this.usageRevisions)
      if (turnKey !== null) {
        this.lastCallByTurn[turnKey] = { attempt: fact.attempt, end: fact.end }
        boundRecord(this.lastCallByTurn)
      }
    }
    return modelCallFacts(fact, turnKey, previous, revision)
  }

  private launchFact(): TraceFactInput {
    return {
      name: `launch:${this.deps.generation}`,
      revision: 1,
      body: {
        type: 'launch',
        agent: this.deps.producer,
        model: { unknown: 'reported_per_request' },
        origin: { kind: this.deps.origin }
      },
      turn: null,
      span: `launch:${this.deps.generation}`,
      parentSpan: null,
      missing: [],
      actor: 'host'
    }
  }

  private async pump() {
    if (this.pumping) {
      return
    }
    this.pumping = true
    try {
      while (this.queue.length > 0 && !this.closed) {
        const job = this.queue[0]
        try {
          if (job.facts.length > 0 || !this.launchKept) {
            const grant = await this.deps.gate(this.deps.scope)
            if (grant === null) {
              if (job.hasLaunch) {
                this.launchKept = false
              }
              this.queue.shift()
              await this.settleJob(job)
              continue
            }
            const outcome = await this.deliver(grant, job)
            if (outcome === 'ended') {
              if (job.hasLaunch) {
                this.launchKept = false
              }
              this.queue.shift()
              await this.settleJob(job)
              continue
            }
          }
          this.queue.shift()
          await this.settleJob(job)
        } catch (error) {
          this.deps.log(`Trace export was not stored: ${failureName(error)}`, error)
          break
        }
      }
    } finally {
      this.pumping = false
    }
  }

  private async deliver(grant: TraceCollectionGrant, job: TraceJob) {
    const facts = job.facts
    if (!this.launchKept && !job.hasLaunch) {
      facts.unshift(this.launchFact())
      job.hasLaunch = true
    }
    const events: TrajectoryEvent[] = []
    let unreadable = 0
    for (const fact of facts) {
      const event = this.seal(grant, fact)
      if (event !== null) {
        events.push(event)
      } else {
        unreadable += 1
      }
    }
    if (unreadable > 0) {
      this.deps.log(`Trace export could not seal ${unreadable} fact(s)`)
    }
    for (let from = 0; events.length > from; from += TRAJECTORY_BATCH_LIMIT) {
      const receipts = await grant.accept(events.slice(from, from + TRAJECTORY_BATCH_LIMIT))
      if (receipts === null) {
        return 'ended'
      }
      const refused = receipts.filter(
        (receipt) => receipt.status === 'rejected' || receipt.status === 'dropped'
      ).length
      if (refused > 0) {
        this.deps.log(`Trace export refused ${refused} fact(s)`)
      }
    }
    if (job.hasLaunch) {
      this.launchKept = true
    }
    return 'delivered'
  }

  private seal(grant: TraceCollectionGrant, fact: TraceFactInput): TrajectoryEvent | null {
    const key = grant.fingerprintKey
    const body: FactBody = { ...fact.body }
    for (const field of ['call', 'inference', 'task']) {
      const value = body[field]
      if (typeof value === 'string') {
        body[field] = traceToken(key, value)
      }
    }
    this.sequence += 1
    const read = sealTraceEvent(
      {
        name: fact.name,
        revision: fact.revision,
        sequence: this.sequence,
        observedAt: new Date(this.now()).toISOString(),
        turn: fact.turn,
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
    return read
  }

  private async settleJob(job: TraceJob) {
    if (job.cursor !== null && job.cursor > this.settledCursor) {
      this.settledCursor = job.cursor
      try {
        const file = join(this.deps.directory, CURSOR_FILE)
        await writeFileDurable(
          durableWriteTempPath(file),
          file,
          JSON.stringify({ cursor: this.settledCursor }),
          0o600
        )
      } catch (error) {
        this.deps.log(`Trace export cursor was not saved: ${failureName(error)}`, error)
      }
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
