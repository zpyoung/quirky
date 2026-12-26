import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  providerDiagnosticOf,
  withProviderDiagnostic
} from '../../shared/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session-failure-words'
import type { AgentSessionProviderHandleLink } from '../../shared/agent-session-provider-handle'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { JsonlRpcAgentConnection } from '../jsonl-rpc/agent-connection'
import { JsonlRpcResponseError } from '../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  providerTimelineSink,
  type ProviderTimelineSink
} from '../native-chat/agent-session-timeline/provider-timeline-plan'
import {
  AgentSessionAcquisitionRefusal,
  type AgentSessionDispatchOutcome,
  type StructuredAgentSessionAcquireInput,
  type StructuredAgentSessionLifecycleEvent
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import type { StructuredAgentSessionProviderOpenResult } from '../native-chat/agent-session-wire/structured-agent-session-provider-open-contract'
import { PiDurableChatTimeline } from './durable-chat-timeline'
import { DurableTraceExport } from './durable-trace-export'
import type { TraceCollectionGate } from '../trajectory-capture/trace-collection-gate'
import { PiDurableEditCards } from './durable-edit-cards'
import {
  PiDurableSessionTools,
  declarePiDurableTools,
  type PiDurableSessionToolDeps
} from './durable-session-tools'
import type { PiDurableModelAccess } from './durable-model-access'
import type { PiDurableApprovedModel } from './durable-model-approvals'
import { WORKER_TOO_OLD } from './durable-model-outcome'
import { PiDurableModelRequests } from './durable-model-requests'
import { discardPiDurableSessionFolder, savePiDurableStop } from './durable-session-storage'
import {
  PI_DURABLE_TRANSPORT,
  piDurableProcessLaunch,
  type PiDurableAgentProfile,
  type PiDurableResolvedLaunch
} from './durable-worker-launch'
import {
  piDurableSubmitReplySchema,
  readPiDurableFrame,
  type PiDurableModelRequest,
  type PiDurableSchedule
} from './durable-worker-protocol'
import { piDurableOwnerEnvironment, type PiDurableHostIdentity } from './durable-session-owner'

const EXIT_DRAIN_MS = 2_000
const STOP_TIMEOUT_MS = 5_000
const LAST_WORDS_MS = 2_000
const EXIT_SEEN_MS = 10_000

export type PiDurableSessionDeps = {
  profile: PiDurableAgentProfile
  host: PiDurableHostIdentity
  models: PiDurableModelAccess
  /** Scoped workspace tools and host verification; absent in tests that never offer them. */
  tools?: PiDurableSessionToolDeps
  chosenModel: (sessionId: string) => string | null
  logger: StructuredAgentSessionLogger
  traces?: TraceCollectionGate
  onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
  /** The saved work has nothing to run now, or cannot go on until a person looks. */
  onAtRest: (session: PiDurableSession) => void
  onCannotGoOn: (session: PiDurableSession, why: string) => void
  /** A send this child first answered as unknown turned out to be saved. */
  onSettledLate: (settlement: {
    sessionId: string
    clientMessageId: string
    providerIdentity: { provider: 'quirky'; clientMessageId: string }
  }) => void
}

/** An approved model and the effort it runs at, as this host resolved them. */
export type PiDurableModelChoice = {
  id: string
  approved: PiDurableApprovedModel
  effort: string | null
}

export type PiDurableDispatch = {
  clientMessageId: string
  /** Null for the practice model. */
  choice: PiDurableModelChoice | null
  isPersons: boolean
  text: string
  requestedAt: number
  beforeWrite?: () => Promise<void>
}

/** One worker process: its connection, what it writes to the journal, and what it still owes. */
export class PiDurableSession {
  readonly generation = randomUUID()
  readonly connection: JsonlRpcAgentConnection
  readonly lane: JsonlRpcTimelineLane
  readonly cards: PiDurableEditCards
  readonly sessionTools: PiDurableSessionTools | null
  /** The sends this child was handed and has not answered. */
  readonly heldSends = new Set<string>()
  openedLink: AgentSessionProviderHandleLink | null = null
  /** What the last message was sent with; undefined until this child is handed one. */
  choice: PiDurableModelChoice | null | undefined
  private readonly sink: ProviderTimelineSink
  private readonly timeline: PiDurableChatTimeline
  private readonly modelRequests: PiDurableModelRequests
  private readonly traceExport: DurableTraceExport | null
  private readonly stopFollowingModels: () => void
  private readonly requestedAt = new Map<string, number>()
  private readonly unknownSends = new Set<string>()
  private readonly ready = Promise.withResolvers<void>()
  private readonly exited = Promise.withResolvers<void>()
  /** What the worker last said it needs; null before it says, and always from an older one. */
  schedule: PiDurableSchedule | null = null
  private cursor = { reached: 0, saved: 0, isSaving: false }
  private wasClosed = false
  private failure?: Error

  constructor(
    readonly input: StructuredAgentSessionAcquireInput,
    readonly launch: PiDurableResolvedLaunch,
    private readonly deps: PiDurableSessionDeps
  ) {
    const { sessionId } = input.identity
    const { agent, displayName } = deps.profile
    const owner = { agent, sessionId, fence: input.fence }
    const sink = input.events && providerTimelineSink(input.events)
    if (!sink) {
      throw new Error(`${displayName} structured chat requires the shared timeline sink`)
    }
    this.sink = sink
    // Read by `open`, which a failed start never reaches.
    this.ready.promise.catch(() => {})
    this.lane = new JsonlRpcTimelineLane({
      sink,
      sessionId,
      agent,
      generation: this.generation,
      namespace: sessionId,
      pauseReading: () => this.connection.pauseReading(),
      resumeReading: () => this.connection.resumeReading(),
      onFailed: (reason) => this.fail(new Error(reason)),
      onInputAccepted: (clientMessageId) => this.confirmSend(clientMessageId)
    })
    this.cards = new PiDurableEditCards(this.lane, (edit) =>
      this.connection.request('settle-edit', edit)
    )
    this.sessionTools = deps.tools
      ? new PiDurableSessionTools({
          tools: deps.tools,
          hostId: deps.host.hostId,
          workspaceId: input.identity.workspaceId,
          sessionId,
          directory: launch.storage.directory,
          toolBuild: launch.program.version ?? 'unknown',
          lane: this.lane,
          isActive: () => !this.wasClosed && !this.connection.closed,
          request: (command, payload) => this.connection.request(command, payload),
          noteVerification: (text) => this.timeline.noteVerification(text),
          turnId: () => this.lane.openTurnId,
          onReceiptFailed: (error) => this.warn('A tool receipt was not saved', error)
        })
      : null
    this.modelRequests = new PiDurableModelRequests({
      access: deps.models,
      agent,
      sessionId,
      generation: this.generation,
      directory: launch.storage.directory,
      onAnswered: ({ id, destination, servedModel }) =>
        this.timeline.noteModelUsed(id, destination, servedModel),
      onRecordFailed: (error) => this.warn('A model request could not be recorded', error),
      onModelCall: (fact) => this.traceExport?.modelCall(fact)
    })
    this.traceExport =
      deps.traces === undefined
        ? null
        : new DurableTraceExport({
            gate: deps.traces,
            scope: {
              host: deps.host.hostId,
              workspace: input.launch?.location.workspaceId ?? '',
              session: sessionId,
              agent
            },
            directory: launch.storage.directory,
            generation: this.generation,
            producer: 'pi-durable',
            producerVersion: launch.program.version,
            origin: launch.previous ? 'resume' : 'new',
            attempt: launch.storage.conversation,
            log: (message, error) => this.warn(message, error)
          })
    this.stopFollowingModels = deps.models.onChanged((change) => {
      if (change.agent === agent && this.openedLink && !this.connection.closed) {
        this.offerModels().catch((error: unknown) => this.warn('Models were not updated', error))
      }
    })
    this.timeline = new PiDurableChatTimeline({
      lane: this.lane,
      journal: sink.journalItems,
      agent,
      agentName: () => deps.profile.displayName,
      sessionId,
      conversation: basename(launch.storage.directory),
      generation: this.generation,
      requestedAt: (request) => this.requestedAt.get(request),
      modelFailure: () => this.modelRequests.failure()?.message ?? null,
      onRunEnded: () => {
        this.cards.ask()
        this.sessionTools?.runEnded()
      }
    })
    this.connection = new JsonlRpcAgentConnection(
      piDurableProcessLaunch(launch, piDurableOwnerEnvironment(deps.host, launch.storage, owner)),
      {
        onRecord: (frame) => this.receive(frame),
        onClose: (error) => this.fail(error),
        onDiagnostic: (message) => this.warn(message),
        onExit: (error) => {
          this.publishExit(error)
            .catch((cause: unknown) => this.warn('Worker exit could not be published', cause))
            // Afterwards, because a busy spending record holds this up.
            .then(() => this.modelRequests.close())
            .catch((cause: unknown) => this.warn('Model access was not closed', cause))
            .finally(() => this.exited.resolve())
        }
      }
    )
  }

  /** Nothing the worker saved runs again until the chat it reports to is ready for it. */
  async open(signal: AbortSignal): Promise<StructuredAgentSessionProviderOpenResult> {
    await waitForPromiseWithSignal(this.ready.promise, signal)
    const link = this.providerLink()
    this.openedLink = link
    if (link.origin === 'created') {
      this.timeline.announceConversation(this.deps.chosenModel(this.input.identity.sessionId))
    }
    this.resume().catch((error: unknown) => this.fail(asError(error)))
    return { link, reportedOptions: { model: '', confirmed: [] } }
  }

  async submit(send: PiDurableDispatch): Promise<AgentSessionDispatchOutcome> {
    const { clientMessageId, text, requestedAt, choice } = send
    this.sessionTools?.revive()
    if (choice && !(await this.offerModels())) {
      return this.rejection(WORKER_TOO_OLD.message)
    }
    await send.beforeWrite?.()
    if (send.isPersons) {
      this.modelRequests.notePersonMessage(clientMessageId)
    }
    this.choice = choice
    if (this.deps.models.approvals.isConfigured(this.deps.profile.agent)) {
      this.timeline.announceModel(choice?.id ?? null)
    }
    this.requestedAt.set(clientMessageId, requestedAt)
    this.heldSends.add(clientMessageId)
    try {
      const reply = await this.connection.request('submit', {
        requestId: clientMessageId,
        text,
        whenBusy: this.lane.openTurnId ? 'steer' : 'followUp',
        ...(choice
          ? {
              model: {
                provider: choice.approved.connection.provider,
                modelId: choice.approved.connection.model,
                ...(choice.effort ? { effort: choice.effort } : {})
              }
            }
          : {})
      })
      if (piDurableSubmitReplySchema.parse(reply).outcome === 'conflict') {
        this.requestedAt.delete(clientMessageId)
        return this.rejection(
          'This message id was already used for a different message, so it was not sent.'
        )
      }
      return { state: 'accepted', providerIdentity: { provider: 'quirky', clientMessageId } }
    } catch (error) {
      // It may have been saved before the answer was lost. The next open asks what was.
      this.unknownSends.add(clientMessageId)
      if (this.connection.closed) {
        await this.exitSeen()
      }
      return { state: 'unknown', reason: asError(error).message }
    } finally {
      this.heldSends.delete(clientMessageId)
    }
  }

  /** The Stop outlives this child: a worker that dies on it leaves it for the next one. */
  async stop(): Promise<void> {
    const stopId = randomUUID()
    const turn = this.lane.openTurnId
    this.sessionTools?.stop()
    await savePiDurableStop(this.launch.storage, stopId)
    await this.connection.request('stop', { stopId }, { timeoutMs: STOP_TIMEOUT_MS })
    if (turn) {
      // The worker answers before it sends the last words, and they belong in the stopped turn.
      await withTimeout(this.turnWritten(turn), LAST_WORDS_MS, undefined)
    }
  }

  private async turnWritten(turn: string): Promise<void> {
    await this.lane.whenTurnLeaves(turn)
    await this.sink.written?.()
  }

  /** Closes the turn of a chat that only waits, and has that saved before the worker is stopped. */
  async rest(): Promise<void> {
    this.timeline.rest(this.schedule?.at)
    await this.lane.drained()
    await this.sink.written?.()
  }

  close(requested = true): ReturnType<JsonlRpcAgentConnection['close']> {
    this.wasClosed ||= requested
    return this.connection.close()
  }

  fail(error: Error): void {
    this.failure ??= error
    this.ready.reject(this.failure)
    if (!this.openedLink || this.wasClosed) {
      return
    }
    this.deps.logger.error(`${this.deps.profile.displayName} session failed`, {
      scope: 'pi-durable',
      sessionId: this.input.identity.sessionId,
      error
    })
    this.close(false).catch((cause: unknown) => this.warn('Worker cleanup failed', cause))
  }

  /** Resolves once this child's exit is in the journal and with the host. */
  whenExited(): Promise<void> {
    return this.exited.promise
  }

  /** The output of a dead worker ends first, and the host gives it messages until its exit. */
  exitSeen(): Promise<void> {
    return withTimeout(this.exited.promise, EXIT_SEEN_MS, undefined)
  }

  async retire(): Promise<void> {
    await this.exited.promise
    await this.lane.drained()
    this.lane.dispose()
    this.traceExport?.close()
  }

  private receive(record: Parameters<typeof readPiDurableFrame>[0]): void {
    const frame = readPiDurableFrame(record)
    if (!frame) {
      return
    }
    switch (frame.type) {
      case 'ready':
        this.ready.resolve()
        return
      case 'schedule':
        this.schedule = { state: frame.state, ...(frame.at === undefined ? {} : { at: frame.at }) }
        if (frame.state !== 'active') {
          this.deps.onAtRest(this)
        }
        return
      case 'refused':
      case 'failed': {
        const { message, name, code } = frame.error
        if (code === 'storage' || name === 'SessionRefusedError') {
          this.deps.onCannotGoOn(this, message)
        }
        this.fail(
          withProviderDiagnostic(
            new AgentSessionAcquisitionRefusal(message),
            providerDiagnostic(message, 'person')
          )
        )
        return
      }
      case 'chat':
        this.timeline.apply(frame)
        this.traceExport?.observe(frame)
        this.cursor.reached = Math.max(this.cursor.reached, frame.cursor)
        this.saveCursor().catch((error: unknown) => {
          // A chat closed first repeats what was not acknowledged when it opens again.
          if (!this.connection.closed) {
            this.warn('Chat cursor was not saved', error)
          }
        })
        return
      case 'unproven-edits':
        this.cards.receive(frame.edits)
        return
      case 'model-request':
        this.answerModelRequest(frame).catch((error: unknown) => {
          // A worker that is gone has no request left to answer.
          if (!this.connection.closed) {
            this.warn('A model request was not answered', error)
          }
        })
        return
      case 'approval-needed':
        this.sessionTools?.need(frame)
        return
      case 'child-state':
        this.timeline.noteChild(frame.child, frame.state, frame.detached)
        return
      case 'tool-request':
        ;(this.sessionTools?.answer(frame) ?? Promise.resolve()).catch((error: unknown) => {
          if (!this.connection.closed) {
            this.warn('A tool request was not answered', error)
          }
        })
    }
  }
  private async resume(): Promise<void> {
    // What a row already holds decides what a replay writes, so the journal has to be bound first.
    this.input.events?.publish()
    await this.sink.written?.()
    if (!this.failure && !this.connection.closed) {
      await this.offerModels()
      await declarePiDurableTools(
        this.sessionTools ? (c, p) => this.connection.request(c, p) : null
      )
      await this.connection.request('resume')
    }
  }

  private async answerModelRequest(request: PiDurableModelRequest): Promise<void> {
    const answer = await this.modelRequests.answer(request)
    await this.connection.request('model-answer', { call: request.call, ...answer })
  }

  /** Tells the worker what is approved now; false when nothing is, or its version can't be told. */
  private async offerModels(): Promise<boolean> {
    const { models, profile } = this.deps
    if (!models.approvals.isConfigured(profile.agent)) {
      return false
    }
    try {
      await this.connection.request('use-models', {
        retryDelayMs: models.retryDelayMs,
        models: models.approvals.list(profile.agent).map((approved) => ({
          provider: approved.connection.provider,
          modelId: approved.connection.model,
          protocol: approved.connection.protocol,
          efforts: approved.efforts,
          contextWindow: approved.contextWindow,
          maxOutputTokens: approved.maxOutputTokens
        }))
      })
      return true
    } catch (error) {
      if (error instanceof JsonlRpcResponseError) {
        return false
      }
      throw error
    }
  }

  /** The worker repeats everything after the cursor, so it moves only past rows already written. */
  private async saveCursor(): Promise<void> {
    if (this.cursor.isSaving) {
      return
    }
    this.cursor.isSaving = true
    try {
      while (this.cursor.reached > this.cursor.saved && !this.connection.closed) {
        const { reached } = this.cursor
        await this.lane.drained()
        const written = await this.sink.written?.()
        if (this.failure || !written?.ok) {
          return
        }
        await this.traceExport?.settledThrough(reached)
        await this.connection.request('acknowledge', { cursor: reached })
        this.cursor.saved = reached
      }
    } finally {
      this.cursor.isSaving = false
    }
  }

  private confirmSend(clientMessageId: string): void {
    this.requestedAt.delete(clientMessageId)
    if (this.unknownSends.delete(clientMessageId)) {
      this.deps.onSettledLate({
        sessionId: this.input.identity.sessionId,
        clientMessageId,
        providerIdentity: { provider: 'quirky', clientMessageId }
      })
    }
  }

  private providerLink(): AgentSessionProviderHandleLink {
    const { previous, storage } = this.launch
    return {
      linkId: randomUUID(),
      handle: {
        transport: PI_DURABLE_TRANSPORT,
        agent: this.deps.profile.agent,
        nativeId: storage.database
      },
      origin: previous ? 'resumed' : 'created',
      mintedAtFence: this.input.fence,
      observedAt: Date.now()
    }
  }

  private rejection(message: string): AgentSessionDispatchOutcome {
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(message, 'person')
        }),
        { agentName: this.deps.profile.displayName, surface: 'rejection' }
      )
    }
  }

  private async publishExit(error: Error): Promise<void> {
    const observedAt = Date.now()
    this.failure ??= error
    this.ready.reject(this.failure)
    this.input.events?.observeExit?.(this.heldSends, observedAt)
    this.stopFollowingModels()
    this.lane.finalize({
      type: 'session.ended',
      verdict: { state: 'interrupted', completedAt: observedAt }
    })
    const drained = this.lane.drained().then(() => true)
    if (!(await withTimeout(drained, EXIT_DRAIN_MS, false))) {
      this.warn('Final timeline did not drain before the exit was published')
    }
    if (!this.openedLink && !this.launch.previous) {
      discardPiDurableSessionFolder(this.launch.storage)
    }
    this.deps.onLifecycle({
      type: 'ended',
      sessionId: this.input.identity.sessionId,
      fence: this.input.fence,
      acquisitionGeneration: this.generation,
      observedAt,
      cause: this.wasClosed ? 'requested-close' : 'unexpected-exit',
      reason: this.failure.message,
      failure: agentSessionFailureFact('providerExited', {
        detail: providerDiagnosticOf(this.failure) ?? providerDiagnosticOf(error)
      })
    })
  }

  private warn(message: string, error?: unknown): void {
    this.deps.logger.warn(`${this.deps.profile.displayName}: ${message}`, {
      scope: 'pi-durable',
      sessionId: this.input.identity.sessionId,
      ...(error === undefined ? {} : { error })
    })
  }
}

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error))
