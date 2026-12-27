import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionCommandRun
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import type { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import { PiRpcContextUsage } from './rpc-context-usage'
import { PiRpcMessages } from './rpc-messages'
import { PiRpcPromptDelivery, piRpcFailureFact } from './rpc-prompt-delivery'
import { PiRpcIdleCheck } from './rpc-idle-check'
import { piRpcRetryActivity } from './rpc-retry-activity'
import { isMalformedPiRpcCustomMessage, piRpcMessageSchema } from './rpc-protocol'
import type { PiRpcAgentData } from './rpc-agent-data'
import type { PiRpcProgressObserver } from './rpc-progress-observer'
import type { PiProgressGuidanceControl } from './rpc-progress-recovery'
import type { PiRpcSubagents } from './rpc-subagents'

export type PiRpcTurnDeps = {
  lane: JsonlRpcTimelineLane
  generation: string
  send: (frame: JsonlRpcRecord) => Promise<void>
  request: (
    command: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number | null }
  ) => Promise<unknown>
  settled: (id: string, outcome: AgentSessionDispatchOutcome) => void
  idle: () => void
  failed: (error: Error) => void
  diagnostic?: (error: unknown) => void
  /** Says what the agent sent that was left out of the chat. */
  dropped?: (reason: string) => void
  /** Names the agent in failures; absent, Pi. */
  agentName?: string
  data?: PiRpcAgentData
  subagents?: PiRpcSubagents
  /** Observation-only stall detection; absent unless the session opted in. It cannot steer. */
  progress?: PiRpcProgressObserver
  /** An idle-confirmed turn end: the one actionable boundary progress recovery may act on. */
  boundary?: () => void
  /** A new user request opened a new objective window in the progress observer. */
  objectiveChanged?: () => void
  /**
   * Pending progress guidance a caller-established same-objective continuation may carry
   * exactly once (FAB-77), consulted by delivery at the definitive write point. Typed
   * through the recovery owner's consumption signature; absent means display-only.
   */
  turnGuidance?: () => PiProgressGuidanceControl | null
}

/** Whose turn is open: Quirky's send, the agent's own, or not yet told apart. */
type TurnOrigin = 'send' | 'agent' | 'undecided'

/** Prompt replies can be idless and arrive after dialogs; they have no elapsed-time deadline. */
export class PiRpcTurns {
  readonly context = new PiRpcContextUsage()
  private readonly messages: PiRpcMessages
  private readonly delivery: PiRpcPromptDelivery
  private readonly idleCheck: PiRpcIdleCheck
  private revision = 0
  private turn = 0
  private active?: string
  private origin: TurnOrigin = 'undecided'
  /** The open turn is a command that has started no agent run so far. */
  private commandOnly = false
  private readonly agentName: string
  private settling = false
  /** Pi said the open turn's run is over: the turn ends unless that same run goes on. */
  private runSettled = false
  /** A send written after the run settled, which Pi has not answered yet. */
  private sendUnanswered = false
  private compacting = false
  /** Aborted when a person stops the open turn; each turn gets its own. */
  private stopping = new AbortController()
  private takenAt: number | null = null
  private ended = false
  private failure?: string
  private lastStopReason?: string

  constructor(private readonly deps: PiRpcTurnDeps) {
    this.agentName = deps.agentName ?? 'Pi'
    this.messages = new PiRpcMessages(deps.generation, this.context, this.agentName)
    this.idleCheck = new PiRpcIdleCheck({
      request: () => deps.request('get_state'),
      current: (revision) =>
        !this.ended &&
        this.settling &&
        !this.compacting &&
        !this.sendUnanswered &&
        revision === this.revision,
      recheckBusy: () => this.runSettled,
      settled: (state) => {
        this.deps.lane.apply(this.context.setModel(state.model ?? undefined, Date.now()))
        this.finish(true)
      },
      failed: deps.failed
    })
    this.delivery = new PiRpcPromptDelivery({
      agentName: this.agentName,
      send: (frame) =>
        deps.send({ ...frame, streamingBehavior: this.working ? 'steer' : 'followUp' }),
      settled: deps.settled,
      failed: deps.failed,
      accepted: (id, at, commandOnly) => {
        this.open(at, 'send', commandOnly)
        // A command answered during a turn it didn't start must not claim that turn.
        const join = this.origin === 'send' ? {} : { join: { turn: `handled:${id}` } }
        this.deps.lane.apply([
          { type: 'input.accepted', clientMessageId: id, requestedAt: at, ...join }
        ])
      },
      commandOnly: () => {
        this.settling = true
        this.probe()
      },
      rejectedAfterAcceptance: (error) => {
        this.failure = error
      },
      beforeWrite: () => {
        // Asking before Pi answers could end the turn under a dialog this send raises.
        this.sendUnanswered = this.runSettled
        this.touch()
      },
      guidance: (frame, continuation, budget) => this.takeGuidance(frame, continuation, budget),
      guidanceCommit: (prepared) => this.deps.turnGuidance?.()?.commitGuidance(prepared),
      guidanceRelease: (prepared) => this.deps.turnGuidance?.()?.releaseGuidance(prepared),
      refused: () => {
        this.sendUnanswered = false
        if (this.active) {
          this.settling = true
          this.probe()
        }
      }
    })
  }

  get holdsDispatch(): boolean {
    return this.delivery.holdsDispatch
  }
  /** Tells of a stop at once, which Pi answers only when its own hooks are done. */
  get stopSignal(): AbortSignal {
    return this.stopping.signal
  }
  /** When Pi last took a message of the person, mid-turn ones included. */
  get messageTakenAt(): number | null {
    return this.takenAt
  }
  private get stopped(): boolean {
    return this.stopping.signal.aborted
  }
  get working(): boolean {
    return this.active !== undefined
  }

  async submit(
    id: string,
    at: number,
    frame: JsonlRpcRecord,
    before?: () => Promise<void>,
    continuation?: boolean
  ): Promise<AgentSessionDispatchOutcome> {
    if (this.ended) {
      throw new Error(`${this.agentName} session ended before dispatch`)
    }
    return this.delivery.submit(id, at, frame, before, continuation)
  }

  /**
   * Live gates rechecked at the definitive write point (delivery calls this after the
   * authorization callback passes, in write order): guidance only rides a
   * caller-established same-objective continuation while idle, uncompacted and
   * unstopped. Arbitrary user instructions, new objectives, slash commands, repairs
   * and compactions leave the send untouched with any reservation still pending.
   */
  private async takeGuidance(frame: JsonlRpcRecord, continuation: boolean, budget: number) {
    if (
      !continuation ||
      this.ended ||
      this.working ||
      this.compacting ||
      this.stopped ||
      frame.type !== 'prompt' ||
      typeof frame.message !== 'string' ||
      frame.message.startsWith('/')
    ) {
      return null
    }
    return this.deps.turnGuidance?.()?.prepareGuidance(frame, continuation, budget) ?? null
  }

  receive(frame: JsonlRpcRecord): void {
    if (this.ended) {
      return
    }
    const at = Date.now()
    switch (frame.type) {
      case 'response':
        if (frame.command === 'prompt') {
          this.delivery.reply(frame)
          if (this.sendUnanswered) {
            this.sendUnanswered = false
            this.probe()
          }
        }
        return
      case 'agent_start':
        // The idle check may not have answered yet; the settled run still keeps its own turn.
        if (this.runSettled) {
          this.finish()
        }
        this.touch()
        this.open(at)
        this.commandStartedRun()
        return
      case 'message_start':
      case 'message_update':
      case 'message_end': {
        if (isMalformedPiRpcCustomMessage(frame)) {
          this.deps.dropped?.('Dropped a malformed custom message from an extension')
          return
        }
        this.touch()
        const message = piRpcMessageSchema.safeParse(frame.message)
        if (message.success && frame.type === 'message_end') {
          if (message.data.role === 'user') {
            this.deps.progress?.newObjective()
            this.deps.objectiveChanged?.()
            this.userMessage(at)
          } else if (message.data.role === 'custom') {
            this.customMessage(frame.message, at)
          } else if (message.data.role === 'assistant') {
            this.lastStopReason = message.data.stopReason
            this.failure =
              message.data.stopReason === 'error'
                ? (message.data.errorMessage ?? `${this.agentName} request failed`)
                : undefined
          }
        }
        this.deps.lane.apply(this.messages.message(frame, at))
        return
      }
      case 'tool_execution_start':
      case 'tool_execution_update':
      case 'tool_execution_end':
        this.touch()
        this.deps.lane.apply(this.messages.tool(frame, this.stopped))
        this.deps.data?.tool(frame)
        this.deps.subagents?.tool(frame, this.active, at)
        this.deps.progress?.tool(frame, at)
        return
      case 'turn_end':
        this.refreshUsage()
        break
      case 'agent_end':
        // This can precede automatic retry or detached compaction.
        break
      case 'agent_settled':
        this.runSettled = true
        this.settling = true
        this.probe()
        return
      case 'compaction_start':
      case 'auto_compaction_start':
        this.revision++
        this.compacting = true
        this.deps.lane.apply(this.context.compacting())
        return
      case 'compaction_end':
      case 'auto_compaction_end':
        this.compacting = false
        this.context.compacted(frame.result)
        if (frame.willRetry === true) {
          if (this.runSettled) {
            this.runSettled = false
            this.settling = false
          }
          this.failure = undefined
          this.lastStopReason = undefined
        }
        this.refreshUsage()
        if (this.settling) {
          this.probe()
        }
        return
      case 'auto_retry_start':
        this.runSettled = false
        this.touch()
        this.deps.lane.apply([piRpcRetryActivity(frame, this.agentName)])
        return
      case 'auto_retry_end':
        this.deps.lane.apply([piRpcRetryActivity(frame, this.agentName)])
        if (frame.success === true) {
          this.failure = undefined
          this.lastStopReason = undefined
        } else {
          this.failure =
            typeof frame.finalError === 'string'
              ? frame.finalError
              : `${this.agentName} auto-retry failed`
        }
        break
    }
  }

  stop(): void {
    this.stopping.abort()
  }

  /** Live turn state read together for progress guards: ended, working, compacting. */
  liveState() {
    return { ended: this.ended, working: this.working, compacting: this.compacting }
  }

  hasEnded(): boolean {
    return this.ended
  }

  isCompacting(): boolean {
    return this.compacting
  }

  beginCommand(command: StructuredAgentSessionCommandRun): void {
    if (this.active) {
      throw new Error(`${this.agentName} is still working`)
    }
    this.deps.lane.beginCommand(command)
    this.active = command.turnId
    this.origin = 'send'
    this.commandOnly = false
    this.runSettled = false
    this.sendUnanswered = false
    this.failure = undefined
    this.lastStopReason = undefined
    this.stopping = new AbortController()
    this.revision++
  }

  commandCompleted(): void {
    this.settling = true
    this.probe()
  }

  commandRejected(): void {
    if (this.active) {
      this.deps.lane.forgetCommand(this.active)
    }
    this.active = undefined
    this.settling = false
    this.revision++
  }

  end(): void {
    this.ended = true
    this.revision++
    this.idleCheck.dispose()
    this.delivery.end()
  }

  private open(at: number, origin: TurnOrigin = 'undecided', commandOnly = false): void {
    if (this.active) {
      return
    }
    this.active = `run:${this.deps.generation}:${++this.turn}`
    this.origin = origin
    this.commandOnly = commandOnly
    this.settling = false
    this.runSettled = false
    this.sendUnanswered = false
    this.failure = undefined
    this.lastStopReason = undefined
    this.stopping = new AbortController()
    this.deps.lane.apply([
      { type: 'turn.open', turn: this.active, at, ...(commandOnly ? { commandOnly } : {}) }
    ])
  }

  private commandStartedRun(): void {
    if (this.active && this.commandOnly) {
      this.commandOnly = false
      this.deps.lane.apply([{ type: 'turn.revise', turn: this.active, commandOnly: false }])
    }
  }

  /** A run's first user or custom message says whose turn it is; a later user message consumes the
   *  next waiting send, which first ends a turn the agent started. */
  private userMessage(at: number): void {
    this.takenAt = at
    if (this.active && this.origin === 'undecided') {
      if (!this.delivery.awaitsEcho) {
        this.markSelfStarted()
        return
      }
      this.origin = 'send'
    } else if (this.active && this.origin === 'agent' && this.delivery.awaitsEcho) {
      // Pi's dialogs outlive this split: only the run that was on screen ends.
      this.deps.lane.apply(this.endEvents(true))
      this.active = undefined
      this.open(at, 'send')
    }
    this.delivery.consumeNext()
  }

  private customMessage(message: unknown, at: number): void {
    if (this.active && this.origin === 'undecided') {
      this.markSelfStarted()
    }
    this.deps.data?.customMessage(message)
    this.deps.subagents?.message(message, at)
  }

  private markSelfStarted(): void {
    if (this.active) {
      this.origin = 'agent'
      this.deps.lane.apply([{ type: 'turn.revise', turn: this.active, startedBy: 'agent' }])
    }
  }

  private probe(): void {
    this.idleCheck.schedule(this.revision)
  }

  private finish(idleBoundary = false): void {
    this.runSettled = false
    this.sendUnanswered = false
    if (!this.active) {
      this.settling = false
      return
    }
    this.deps.lane.apply(this.endEvents())
    this.active = undefined
    this.settling = false
    this.messages.reset()
    this.deps.progress?.idle(Date.now())
    this.deps.idle()
    if (idleBoundary) {
      this.deps.boundary?.()
    }
  }

  /** What ends the open turn: the agent data it owes, its error row, then the turn itself. */
  private endEvents(requestsStayOpen?: true): ProviderTimelineEvent[] {
    this.deps.data?.flush()
    const outcome = this.stopped
      ? 'cancellation'
      : this.failure || this.lastStopReason === 'error'
        ? 'failure'
        : 'success'
    const events: ProviderTimelineEvent[] = []
    if (outcome === 'failure' && this.failure) {
      const fact = piRpcFailureFact(this.failure)
      events.push({
        type: 'item.close',
        item: `error:${this.active}`,
        body: {
          kind: 'status',
          tone: 'error',
          ...agentSessionFailureWords(fact, { agentName: this.agentName, surface: 'row' })
        }
      })
    }
    events.push({
      type: 'turn.end',
      at: Date.now(),
      state: this.stopped ? 'interrupted' : 'completed',
      outcome,
      ...(requestsStayOpen ? { requestsStayOpen } : {})
    })
    return events
  }

  private refreshUsage(): void {
    void this.deps
      .request('get_session_stats')
      .then((value) => {
        if (!this.ended) {
          this.deps.lane.apply(this.context.stats(value, Date.now()))
        }
      })
      .catch((error: unknown) => this.deps.diagnostic?.(error))
  }
  /** Makes an idle answer on its way stale. A settled run's check is asked again, never dropped. */
  private touch(): void {
    this.revision++
    this.settling = this.runSettled
    if (this.runSettled) {
      this.probe()
    }
  }
}
