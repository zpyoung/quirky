// Reads Pi's hooks as facts for a trajectory. Prompts, tool arguments, output, paths and error text
// are looked at here at most, and only identifiers, counts, fixed classes and keyed fingerprints of
// them leave.

import type {
  PiHookContext,
  PiHookEvents,
  PiToolCall,
  PiTools,
  TrajectoryFact
} from '@quirky/plugin-sdk/harness-bridge'
import type {
  Known,
  TrajectoryBody,
  TrajectoryContext,
  TrajectoryOutcome
} from '@quirky/plugin-sdk/trajectory'
import {
  trajectoryCallDigest,
  trajectoryInputFingerprint
} from '@quirky/plugin-sdk/trajectory-fingerprint'
import { PiCallRepeats } from './pi-call-repeats'
import { amount, matching, member, text } from './pi-event-values'
import { piFileEdit } from './pi-file-edits'
import { piReadContent, piReadSource } from './pi-file-reads'
import { PiSessionBranch } from './pi-session-branch'
import { CHILD_TOOL, PiSubagentWork } from './pi-subagent-work'
import { piToolEnding } from './pi-tool-endings'
import { piRequestUsage, usageIdentity } from './pi-usage'
import { PiRequestFingerprints } from './request-fingerprints'

const ENTRY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const PROGRESS_EVERY_MS = 1000
const OPEN_CALLS = 1024

type Run = { number: number; cancelled: boolean; partial: boolean }
/** A tool call and everything done for it, which stays with the run that started it. */
export type TraceWork = { call: string; run: Run | null; branch: string; toolSpan: string }
type OpenCall = TraceWork & {
  inference: string
  parentSpan: Known<string>
  name: Known<string>
  startedAt: string
  /** Whether a child is known to run for it. */
  hasChild: boolean
  /** The file lines it reads, or null for a call that reads none. */
  reads: Known<string> | null
  progress: { fact: Omit<TrajectoryFact, 'sequence'>; at: number }
}
type Request = {
  inference: string
  retryOf: string | null
  revision: number
  reported: string
  sent: TrajectoryContext['request']
}
type Placed = Partial<
  Pick<TrajectoryFact, 'revision' | 'observedAt' | 'parentSpan' | 'missing' | 'actor' | 'tool'>
>

export type PiTraceSource = {
  runs(): number
  toolNames(): string[]
  tools: Pick<PiTools, 'getAllTools'>
}

export class PiTraceFacts {
  private run: Run | null = null
  private latestRun: Run | null = null
  private request: Request | null = null
  /** The last finished request: what tool calls belong to, and what a retry repeats. */
  private answered: { inference: string; stopReason: string | undefined } | null = null
  private retryOf: string | null = null
  private requests = 0
  private failedCompactions = 0
  private readonly calls = new Map<string, OpenCall>()
  /** Null for a Quirky whose events have no room for them. */
  private readonly requestPrints: PiRequestFingerprints | null
  private readonly branch = new PiSessionBranch()
  private readonly repeats = new PiCallRepeats()
  private readonly children = new PiSubagentWork((work, name, span, body, observedAt) =>
    this.emit(work, name, span, body, {
      parentSpan: work.toolSpan,
      ...(observedAt ? { observedAt } : {})
    })
  )

  constructor(
    private readonly fingerprintKey: string,
    /** Tells apart what Pi gives no identity, and only that. */
    private readonly process: string,
    private source: PiTraceSource,
    private readonly add: (fact: Omit<TrajectoryFact, 'sequence'>) => void,
    { withContext = false } = {}
  ) {
    this.requestPrints = withContext ? new PiRequestFingerprints(fingerprintKey) : null
  }

  /** A reload replaces the Pi it was reading. */
  readFrom(source: PiTraceSource): void {
    this.source = source
  }

  /** Stops following the run. What is still open keeps its identity, so an ending seen after
   *  collection starts again closes the call or child that began before. */
  paused(): void {
    if (this.run) {
      this.run.partial = true
    }
    this.run = null
    this.request = null
    this.answered = null
    this.retryOf = null
    this.repeats.forget()
    this.requestPrints?.forget()
    this.branch.moved()
  }

  conversationChosen({ messages }: PiHookEvents['context']): void {
    this.requestPrints?.conversation(messages)
  }

  requestSending({ payload }: PiHookEvents['before_provider_request']): void {
    this.requestPrints?.sending(payload)
  }

  /** `partial` when some of its turn went by unobserved. */
  runStarted(partial: boolean): void {
    // Without a settlement in between, Pi is trying the failed request again.
    const failed = this.run && this.answered?.stopReason === 'error'
    this.retryOf = failed ? (this.answered?.inference ?? null) : null
    this.enterRun(partial || this.run?.partial === true)
  }

  runSettled({ aborted }: PiHookEvents['agent_settled'], { sessionManager }: PiHookContext): void {
    const run = this.run ?? this.enterRun(true)
    this.branch.follow(sessionManager)
    run.cancelled = aborted === true
    this.run = null
    this.repeats.forget()
    if (run.number === 0) {
      return
    }
    const leaf = this.entry(sessionManager)
    const id = leaf ?? this.unidentified(`run-${run.number}`)
    this.emit(
      { run, branch: this.branch.current() },
      `settlement:${id}`,
      `settlement-${id}`,
      { type: 'settlement', target: 'turn', outcome: this.runOutcome(aborted) },
      {
        missing: [
          ...(run.partial ? ['capture_started_late'] : []),
          ...(leaf ? [] : ['session_entry'])
        ]
      }
    )
  }

  messageStarted({ message }: { message: object }, { sessionManager }: PiHookContext): void {
    const role = member(message, 'role')
    if (role === 'user') {
      this.retryOf = null
    } else if (role === 'custom') {
      this.children.notified(message)
    } else if (role === 'assistant') {
      this.run ??= this.enterRun(true)
      this.branch.follow(sessionManager)
      this.requests += 1
      this.request = {
        // The entry a request answers is its own: Pi saves every reply, a failed one too.
        inference: this.entry(sessionManager) ?? this.unidentified(`request-${this.requests}`),
        retryOf: this.retryOf,
        revision: 0,
        reported: '',
        sent: this.requestPrints?.answered()
      }
      this.retryOf = null
      this.reportUsage(message, false)
    }
  }

  messageUpdated({ message }: { message: object }): void {
    if (this.request && usageIdentity(message) !== this.request.reported) {
      this.reportUsage(message, false)
    }
  }

  messageEnded({ message }: { message: object }): void {
    if (this.request && member(message, 'role') === 'assistant') {
      this.reportUsage(message, true)
      this.answered = {
        inference: this.request.inference,
        stopReason: text(member(message, 'stopReason'))
      }
      this.request = null
    }
  }

  private readSource(
    event: PiHookEvents['tool_execution_start'],
    { cwd }: PiHookContext
  ): Known<string> | null {
    return piReadSource(this.fingerprintKey, event, cwd, this.source.tools.getAllTools())
  }

  toolStarted(event: PiHookEvents['tool_execution_start'], context: PiHookContext): void {
    const work = this.placeCall(event, context)
    const { call, inference, toolSpan, parentSpan, name, run } = work
    const input = trajectoryInputFingerprint(this.fingerprintKey, event.args)
    const retryOf = this.repeats.started(
      { call, inference, tool: event.toolName, input },
      run?.partial === false
    )
    const body = { type: 'tool', phase: 'started', call, name, retryOf } as const
    const fact = this.fact(work, `tool-start:${call}`, toolSpan, body, {
      parentSpan,
      tool: { input }
    })
    this.calls.set(event.toolCallId, {
      ...work,
      startedAt: fact.observedAt,
      hasChild: false,
      reads: this.requestPrints && this.readSource(event, context),
      progress: { fact, at: Date.now() }
    })
    const [oldest] = this.calls.keys()
    if (this.calls.size > OPEN_CALLS && oldest !== undefined) {
      this.calls.delete(oldest)
    }
    this.add(fact)
  }

  /** Progress is a newer revision of the start; what it says about the output stays here. */
  toolProgressed({ toolCallId, toolName }: PiToolCall): void {
    const open = this.calls.get(toolCallId)
    if (!open) {
      return
    }
    if (toolName === CHILD_TOOL) {
      this.childRan(open)
    }
    const { progress } = open
    if (Date.now() - progress.at >= PROGRESS_EVERY_MS) {
      progress.at = Date.now()
      progress.fact = {
        ...progress.fact,
        revision: progress.fact.revision + 1,
        observedAt: new Date().toISOString()
      }
      this.add(progress.fact)
    }
  }

  toolEnded(event: PiHookEvents['tool_execution_end'], context: PiHookContext): void {
    const open = this.calls.get(event.toolCallId)
    this.calls.delete(event.toolCallId)
    const work = open ?? this.placeCall(event, context)
    const { call, toolSpan, parentSpan, name, run } = work
    const ending = piToolEnding(event, {
      registered: typeof name === 'string',
      cancelled: run?.cancelled === true || context.signal?.aborted === true
    })
    const { outcome, errorClass } = ending
    this.repeats.ended(call, outcome)
    const durationMs = amount(event.durationMs)
    const content =
      this.requestPrints && outcome === 'success'
        ? piReadContent(this.fingerprintKey, event, open?.reads ?? null)
        : null
    const body = {
      type: 'tool',
      phase: 'ended',
      call,
      name,
      outcome,
      durationMs: durationMs === undefined ? { unknown: 'never_ran' } : Math.round(durationMs),
      ...(content ? { context: { version: 1, result: content } } : {})
    } as const
    this.emit(work, `tool-end:${call}`, toolSpan, body, {
      parentSpan,
      missing: open ? [] : ['tool_start'],
      ...(errorClass ? { tool: { errorClass } } : {})
    })
    if (errorClass === 'blocked') {
      const denied = { type: 'intervention', action: 'deny' } as const
      const placed = { parentSpan: toolSpan, actor: 'unknown' } as const
      this.emit(work, `deny:${call}`, `deny-${call}`, denied, placed)
    }
    const edit =
      outcome === 'success'
        ? piFileEdit(this.fingerprintKey, event, context.cwd, this.source.tools.getAllTools())
        : null
    if (edit) {
      this.emit(work, `edit:${call}`, `edit-${call}`, edit, { parentSpan: toolSpan })
    }
    this.children.read(event.toolName, event.result)
    // Pi times every call it runs, so one without a time was refused before it had a child.
    if (event.toolName === CHILD_TOOL && (open?.hasChild || durationMs !== undefined)) {
      if (open) {
        this.childRan(open)
      }
      this.children.returned(work, event.result, ending)
    }
  }

  branchMoved(): void {
    this.branch.moved()
  }

  compacted(event: PiHookEvents['session_compact'], { sessionManager }: PiHookContext): void {
    this.branch.follow(sessionManager)
    const { compactionEntry: entry } = event
    const saved = matching(member(entry, 'id'), ENTRY)
    const id = saved ?? this.unidentified('compaction')
    const span = `compaction-${id}`
    const missing = saved ? [] : ['session_entry']
    const tokensBefore = amount(member(entry, 'tokensBefore'))
    this.emitCompaction(id, event.reason, 'success', tokensBefore, missing)
    if (member(entry, 'usage') !== undefined) {
      const body = {
        type: 'usage',
        inference: id,
        retryOf: null,
        ...piRequestUsage(entry, 'finished')
      } as const
      this.emit(this.here(), `usage:${id}`, `request-${id}`, body, { parentSpan: span, missing })
    }
  }

  compactionFailed(
    { reason, aborted }: PiHookEvents['session_compact_failed'],
    { sessionManager }: PiHookContext
  ): void {
    // Pi saves nothing for one that failed, so it has no identity of its own.
    this.failedCompactions += 1
    const id = this.unidentified(`compaction-${this.failedCompactions}`)
    const outcome = aborted === true ? 'cancellation' : 'failure'
    this.branch.follow(sessionManager)
    this.emitCompaction(id, reason, outcome, undefined, ['session_entry'])
  }

  private childRan(open: OpenCall): void {
    if (!open.hasChild) {
      open.hasChild = true
      this.children.started(open, open.startedAt)
    }
  }

  private emitCompaction(
    id: string,
    reason: string | undefined,
    outcome: TrajectoryOutcome,
    tokensBefore: number | undefined,
    missing: string[]
  ): void {
    const automatic = reason === 'threshold' || reason === 'overflow'
    const body = {
      type: 'compaction',
      trigger: automatic
        ? 'automatic'
        : reason === 'manual'
          ? 'manual'
          : { unknown: 'not_reported' },
      tokensBefore: tokensBefore ?? { unknown: 'not_reported' },
      tokensAfter: { unknown: 'not_reported' },
      outcome
    } as const
    this.emit(this.here(), `compaction:${id}`, `compaction-${id}`, body, { missing })
  }

  private runOutcome(aborted: boolean | undefined): Known<TrajectoryOutcome> {
    if (aborted === true) {
      return 'cancellation'
    }
    if (!this.answered) {
      return { unknown: 'capture_started_late' }
    }
    return this.answered.stopReason === 'error' ? 'failure' : 'success'
  }

  private reportUsage(message: object, finished: boolean): void {
    const { request } = this
    if (!request) {
      return
    }
    request.revision += 1
    request.reported = usageIdentity(message)
    const { inference, retryOf, revision, sent } = request
    const stage = finished ? 'finished' : 'streaming'
    const body = {
      type: 'usage',
      inference,
      retryOf,
      ...piRequestUsage(message, stage),
      ...(finished && sent ? { context: { version: 1, request: sent } } : {})
    } as const
    this.emit(this.here(), `usage:${inference}`, `request-${inference}`, body, {
      revision,
      missing: finished ? [] : ['request_in_progress']
    })
  }

  /** A run left and entered again is the same one, with the same calls. */
  private enterRun(partial: boolean): Run {
    const number = this.source.runs()
    const again = this.latestRun?.number === number ? this.latestRun : null
    const run = again ?? { number, cancelled: false, partial }
    run.partial ||= partial
    this.run = run
    this.latestRun = run
    return run
  }

  private placeCall(
    event: PiToolCall,
    { sessionManager }: PiHookContext
  ): Omit<OpenCall, 'startedAt' | 'hasChild' | 'reads' | 'progress'> {
    this.run ??= this.enterRun(true)
    this.branch.follow(sessionManager)
    const { toolCallId, toolName, parentToolCallId } = event
    const parent = parentToolCallId === undefined ? undefined : this.calls.get(parentToolCallId)
    const answered = this.answered?.inference
    const inference = parent?.inference ?? answered ?? this.unidentified('request')
    const call = `${inference}.${trajectoryCallDigest(this.fingerprintKey, toolCallId)}`
    const request = parentToolCallId === undefined && answered ? `request-${answered}` : undefined
    const registered = TOOL_NAME.test(toolName) && this.source.toolNames().includes(toolName)
    return {
      call,
      inference,
      toolSpan: `tool-${call}`,
      ...this.here(),
      parentSpan: parent?.toolSpan ?? request ?? { unknown: 'parent_not_reported' },
      // A name the model made up is its own text, not an identifier.
      name: registered ? toolName : { unknown: 'tool_not_registered' }
    }
  }

  private here(): Pick<TraceWork, 'run' | 'branch'> {
    return { run: this.run, branch: this.branch.current() }
  }

  private entry(tree: PiHookContext['sessionManager']): string | undefined {
    return matching(tree.getLeafId(), ENTRY)
  }

  private unidentified(what: string): string {
    return `unidentified-${what}-${this.process}`
  }

  private fact(
    { run, branch }: Pick<TraceWork, 'run' | 'branch'>,
    name: string,
    span: string,
    body: TrajectoryBody | Record<string, unknown>,
    placed: Placed = {}
  ): Omit<TrajectoryFact, 'sequence'> {
    return {
      name,
      revision: 1,
      observedAt: new Date().toISOString(),
      run: run?.number ?? null,
      branch,
      actor: 'agent',
      span,
      parentSpan: null,
      missing: [],
      ...placed,
      body: { ...body }
    }
  }

  private emit(...args: Parameters<PiTraceFacts['fact']>): void {
    this.add(this.fact(...args))
  }
}
